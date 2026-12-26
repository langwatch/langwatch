"""A call through an Azure API gateway carries the provider's own key, and only that key.

The gateway branch hands litellm its own OpenAI client. Every call here runs
through the real patched litellm and that client, against a local stand-in
that records the headers it was sent. The process environment also holds an
OpenAI key, organisation and project, so the recorded headers show which
values the call used.

Spec: specs/model-providers/azure-api-gateway-credentials.feature
"""

import asyncio
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import litellm
import pytest

from langevals_core.litellm_patch import RequestEndpointWithoutKeyError, patch_litellm
from langevals_core.request_env import bind_request_env, request_env

MESSAGES = [{"role": "user", "content": "Is the answer correct?"}]
SERVER_KEY = "server-dummy"
REQUEST_KEY = "request-dummy"


class _Gateway:
    """An OpenAI-compatible stand-in on loopback that records each request's headers."""

    def __init__(self):
        self.requests: list[dict] = []
        gateway = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("content-length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                gateway.requests.append(
                    {
                        "path": self.path,
                        "headers": {key.lower(): value for key, value in self.headers.items()},
                    }
                )
                data = json.dumps(
                    {
                        "id": "chatcmpl-1",
                        "object": "chat.completion",
                        "created": 1,
                        "model": body.get("model"),
                        "choices": [
                            {
                                "index": 0,
                                "message": {"role": "assistant", "content": "yes"},
                                "finish_reason": "stop",
                            }
                        ],
                        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                    }
                ).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/openai"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def gateway():
    stand_in = _Gateway()
    yield stand_in
    stand_in.close()


@pytest.fixture(autouse=True)
def server_environment(monkeypatch):
    """An OpenAI key, organisation and project in the process environment."""
    for key in list(os.environ):
        if key.startswith("X_LITELLM_"):
            monkeypatch.delenv(key)
    for key in (
        "OPENAI_BASE_URL",
        "OPENAI_API_BASE",
        "BLOCK_LOCAL_HTTP_CALLS",
        "ALLOWED_PROXY_HOSTS",
        "AZURE_DEPLOYMENT_NAME",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", SERVER_KEY)
    monkeypatch.setenv("OPENAI_ORG_ID", "org-server-dummy")
    monkeypatch.setenv("OPENAI_PROJECT_ID", "proj-server-dummy")
    bind_request_env(None)  # an earlier test may have bound an evaluator's env
    patch_litellm()


def gateway_env(url: str, api_key) -> dict:
    env = {
        "X_LITELLM_api_base": url,
        "X_LITELLM_use_azure_gateway": "true",
        "X_LITELLM_api_version": "2024-06-01",
        "X_LITELLM_extra_headers": json.dumps({"x-acme-gateway": "acme"}),
    }
    if api_key is not None:
        env["X_LITELLM_api_key"] = api_key
    return env


def complete_sync():
    return litellm.completion(model="azure/gpt-4o", messages=MESSAGES)


def complete_async():
    return asyncio.run(litellm.acompletion(model="azure/gpt-4o", messages=MESSAGES))


CALLS = {"completion": complete_sync, "acompletion": complete_async}


def assert_only_the_provider_key(request: dict):
    headers = request["headers"]
    assert headers["authorization"] == f"Bearer {REQUEST_KEY}"
    assert "openai-organization" not in headers
    assert "openai-project" not in headers
    assert headers["x-acme-gateway"] == "acme"
    assert request["path"] == "/openai/chat/completions?api-version=2024-06-01"


# @scenario "An evaluator call through an Azure gateway carries the provider's key"
@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS.keys())
def test_a_gateway_call_carries_only_the_request_key(gateway, call):
    with request_env(gateway_env(gateway.url, REQUEST_KEY)):
        response = call()

    assert response.choices[0].message.content == "yes"
    assert len(gateway.requests) == 1
    assert_only_the_provider_key(gateway.requests[0])


# @scenario "An evaluator call through an Azure gateway with no key is refused"
@pytest.mark.parametrize("call", CALLS.values(), ids=CALLS.keys())
@pytest.mark.parametrize("api_key", [None, "", "   "], ids=["absent", "empty", "blank"])
def test_a_gateway_call_without_a_request_key_is_refused_and_sends_nothing(
    gateway, call, api_key
):
    with request_env(gateway_env(gateway.url, api_key)):
        with pytest.raises(RequestEndpointWithoutKeyError):
            call()

    assert gateway.requests == []


# @scenario "A gateway call takes no key named for another call"
@pytest.mark.parametrize("name", ["AZURE_OPENAI_API_KEY", "AZURE_API_KEY"])
def test_a_gateway_call_does_not_take_an_unprefixed_key_from_the_request(gateway, name):
    env = {**gateway_env(gateway.url, None), name: "server-azure-dummy"}
    with request_env(env):
        with pytest.raises(RequestEndpointWithoutKeyError):
            complete_sync()

    assert gateway.requests == []


# @scenario "A gateway call takes no key named for another call"
def test_a_gateway_given_as_call_arguments_does_not_take_an_unprefixed_request_key(gateway):
    with request_env({"AZURE_API_KEY": "server-azure-dummy"}):
        with pytest.raises(RequestEndpointWithoutKeyError):
            litellm.completion(
                model="azure/gpt-4o",
                messages=MESSAGES,
                api_base=gateway.url,
                use_azure_gateway="true",
                api_version="2024-06-01",
            )

    assert gateway.requests == []


# @scenario "A gateway call takes no key named for another call"
def test_a_gateway_call_with_its_own_key_ignores_an_unprefixed_one(gateway):
    env = {**gateway_env(gateway.url, REQUEST_KEY), "AZURE_OPENAI_API_KEY": "server-azure-dummy"}
    with request_env(env):
        complete_sync()

    assert len(gateway.requests) == 1
    assert_only_the_provider_key(gateway.requests[0])


# @scenario "A gateway the server's own environment sets keeps that environment's key"
def test_a_gateway_set_in_the_server_environment_sends_its_key(gateway, monkeypatch):
    monkeypatch.setenv("X_LITELLM_use_azure_gateway", "true")
    monkeypatch.setenv("X_LITELLM_api_base", gateway.url)
    monkeypatch.setenv("X_LITELLM_api_version", "2024-06-01")
    monkeypatch.setenv("X_LITELLM_api_key", SERVER_KEY)

    complete_sync()

    assert len(gateway.requests) == 1
    assert gateway.requests[0]["headers"]["authorization"] == f"Bearer {SERVER_KEY}"


# @scenario "A gateway the server's own environment sets keeps that environment's key"
def test_a_request_named_gateway_does_not_take_the_server_environment_key(gateway, monkeypatch):
    monkeypatch.setenv("X_LITELLM_api_key", SERVER_KEY)
    with request_env(gateway_env(gateway.url, None)):
        with pytest.raises(RequestEndpointWithoutKeyError):
            complete_sync()

    assert gateway.requests == []


# @scenario "Gateway parameters passed as call arguments follow the same rule"
def test_gateway_params_given_as_call_arguments_carry_their_own_key(gateway):
    response = litellm.completion(
        model="azure/gpt-4o",
        messages=MESSAGES,
        api_key=REQUEST_KEY,
        api_base=gateway.url,
        use_azure_gateway="true",
        api_version="2024-06-01",
        extra_headers={"x-acme-gateway": "acme"},
    )

    assert response.choices[0].message.content == "yes"
    assert len(gateway.requests) == 1
    assert_only_the_provider_key(gateway.requests[0])


# @scenario "Gateway parameters passed as call arguments follow the same rule"
def test_gateway_params_given_as_call_arguments_without_a_key_are_refused(gateway):
    with pytest.raises(RequestEndpointWithoutKeyError):
        litellm.completion(
            model="azure/gpt-4o",
            messages=MESSAGES,
            api_base=gateway.url,
            use_azure_gateway="true",
            api_version="2024-06-01",
        )

    assert gateway.requests == []
