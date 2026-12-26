"""A clustering request's own endpoint is called with the request's own key.

The request names its model endpoints in `litellm_params` and
`embeddings_litellm_params`. These run the real patched litellm against a local
stand-in that records each request, with an OpenAI key also in the process
environment, so the recorded requests show which key each call used.

Spec: specs/model-providers/azure-api-gateway-credentials.feature
"""

import json
import os
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import langevals_topic_clustering.batch_clustering as batch_clustering
from langevals_core.engine_proxy import ENGINE_PROXY_API_KEY, ENGINE_PROXY_HEADER, ENGINE_SECRET_HEADER
from langevals_core.litellm_patch import patch_litellm
from langevals_core.request_env import bind_request_env

SERVER_KEY = "server-dummy"
REQUEST_KEY = "request-dummy"
DIMENSIONS = 1536


def vector(text):
    values = [0.0] * DIMENSIONS
    values[zlib.crc32(text.encode()) % DIMENSIONS] = 1.0
    return values


class _Recorder:
    """An OpenAI-compatible stand-in on loopback that records each request."""

    def __init__(self):
        self.requests: list[dict] = []
        recorder = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("content-length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                recorder.requests.append(
                    {
                        "path": self.path,
                        "authorization": self.headers.get("authorization"),
                        "body": body,
                    }
                )
                if self.path.split("?")[0].endswith("/embeddings"):
                    inputs = body["input"] if isinstance(body["input"], list) else [body["input"]]
                    payload = {
                        "object": "list",
                        "data": [
                            {"object": "embedding", "index": i, "embedding": vector(text)}
                            for i, text in enumerate(inputs)
                        ],
                        "model": body.get("model"),
                        "usage": {"prompt_tokens": 1, "total_tokens": 1},
                    }
                else:
                    fields = body["tools"][0]["function"]["parameters"]["properties"]
                    arguments = json.dumps({field: f"Name {field}" for field in fields})
                    payload = {
                        "id": "chatcmpl-1",
                        "object": "chat.completion",
                        "created": 1,
                        "model": body.get("model"),
                        "choices": [
                            {
                                "index": 0,
                                "finish_reason": "stop",
                                "message": {
                                    "role": "assistant",
                                    "content": None,
                                    "tool_calls": [
                                        {
                                            "id": "call_1",
                                            "type": "function",
                                            "function": {"name": "topicNames", "arguments": arguments},
                                        }
                                    ],
                                },
                            }
                        ],
                        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                    }
                data = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def recorder():
    stand_in = _Recorder()
    yield stand_in
    stand_in.close()


@pytest.fixture(autouse=True)
def server_environment(monkeypatch):
    for key in list(os.environ):
        if key.startswith("X_LITELLM_"):
            monkeypatch.delenv(key)
    for key in (
        "OPENAI_BASE_URL",
        "OPENAI_API_BASE",
        "BLOCK_LOCAL_HTTP_CALLS",
        "ALLOWED_PROXY_HOSTS",
        "LANGWATCH_NLP_SERVICE",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", SERVER_KEY)
    bind_request_env(None)  # an earlier test may have bound an evaluator's env
    patch_litellm()


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(batch_clustering, "build_hierarchy", one_topic_hierarchy)
    app = FastAPI()
    batch_clustering.setup_endpoints(app)
    return TestClient(app, raise_server_exceptions=False)


def one_topic_hierarchy(*_args, **_kwargs):
    samples = [
        {"trace_id": f"trace_{i}", "input": f"question {i}", "embeddings": vector(f"question {i}")}
        for i in range(6)
    ]
    return {"Topic 1": {"Subtopic 1": samples}}


def batch_body(litellm_params, embeddings_litellm_params):
    traces = [
        {"trace_id": f"trace_{i}", "input": f"question {i}", "topic_id": None, "subtopic_id": None}
        for i in range(2)
    ]
    return {
        "project_id": "project_1",
        "traces": traces,
        "litellm_params": litellm_params,
        "embeddings_litellm_params": embeddings_litellm_params,
    }


def keyed_embeddings(recorder):
    return {
        "model": "openai/text-embedding-3-small",
        "api_base": f"{recorder.origin}/v1",
        "api_key": REQUEST_KEY,
    }


# @scenario "A clustering model endpoint without a key is refused"
def test_a_naming_endpoint_without_a_key_is_refused(client, recorder):
    litellm_params = {"model": "openai/gpt-4o", "api_base": f"{recorder.origin}/v1"}

    response = client.post(
        "/topics/batch_clustering", json=batch_body(litellm_params, keyed_embeddings(recorder))
    )

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "model_provider_key_missing"
    embedding_calls = [r for r in recorder.requests if r["path"].endswith("/embeddings")]
    naming_calls = [r for r in recorder.requests if not r["path"].endswith("/embeddings")]
    assert embedding_calls, "the route ran up to its embeddings"
    assert all(r["authorization"] == f"Bearer {REQUEST_KEY}" for r in embedding_calls)
    assert naming_calls == []


# @scenario "A clustering call through an Azure gateway carries the row's key"
def test_an_azure_gateway_naming_call_carries_the_row_key(client, recorder):
    litellm_params = {
        "model": "azure/gpt-4o",
        "api_base": f"{recorder.origin}/openai",
        "api_key": REQUEST_KEY,
        "use_azure_gateway": "true",
        "api_version": "2024-06-01",
    }

    response = client.post(
        "/topics/batch_clustering", json=batch_body(litellm_params, keyed_embeddings(recorder))
    )

    naming_calls = [r for r in recorder.requests if r["path"].startswith("/openai/")]
    assert response.status_code == 200
    assert naming_calls
    assert all(r["authorization"] == f"Bearer {REQUEST_KEY}" for r in naming_calls)


# @scenario "Azure clustering embeddings are not sent the dimensions the route strips"
def test_azure_embeddings_are_not_sent_the_dimensions_the_route_strips(client, recorder):
    embeddings = {
        "model": "azure/acme-ada",
        "api_base": recorder.origin,
        "api_key": REQUEST_KEY,
        "api_version": "2024-06-01",
        "dimensions": "1536",
    }
    litellm_params = {"model": "openai/gpt-4o", "api_base": f"{recorder.origin}/v1", "api_key": REQUEST_KEY}

    response = client.post("/topics/batch_clustering", json=batch_body(litellm_params, embeddings))

    embedding_calls = [r for r in recorder.requests if "/embeddings" in r["path"]]
    assert response.status_code == 200
    assert embedding_calls
    assert all("dimensions" not in r["body"] for r in embedding_calls)


# @scenario "Clustering through the engine proxy keeps working under a blocking policy"
def test_calls_through_the_engine_proxy_still_pass_the_fence(client, recorder, monkeypatch):
    monkeypatch.setenv("BLOCK_LOCAL_HTTP_CALLS", "true")
    monkeypatch.setenv("LANGWATCH_NLP_SERVICE", recorder.origin)
    proxy = f"{recorder.origin}/go/proxy/v1"
    params = {"api_base": proxy, "api_key": ENGINE_PROXY_API_KEY}

    response = client.post(
        "/topics/batch_clustering",
        json=batch_body(
            {"model": "openai/gpt-4o", **params},
            {"model": "openai/text-embedding-3-small", **params},
        ),
        headers={ENGINE_PROXY_HEADER: proxy, ENGINE_SECRET_HEADER: "engine-dummy"},
    )

    assert response.status_code == 200
    assert {r["path"] for r in recorder.requests} == {
        "/go/proxy/v1/embeddings",
        "/go/proxy/v1/chat/completions",
    }


# @scenario "A clustering endpoint the outbound policy refuses is answered as an error"
def test_a_naming_endpoint_the_policy_refuses_is_answered_without_retrying(client, recorder, monkeypatch):
    monkeypatch.setenv("BLOCK_LOCAL_HTTP_CALLS", "true")
    monkeypatch.setenv("LANGWATCH_NLP_SERVICE", recorder.origin)
    proxy = f"{recorder.origin}/go/proxy/v1"
    embeddings = {"model": "openai/text-embedding-3-small", "api_base": proxy, "api_key": ENGINE_PROXY_API_KEY}
    naming = {"model": "openai/gpt-4o", "api_base": "http://10.0.5.3/v1", "api_key": REQUEST_KEY}

    started = time.monotonic()
    response = client.post(
        "/topics/batch_clustering",
        json=batch_body(naming, embeddings),
        headers={ENGINE_PROXY_HEADER: proxy, ENGINE_SECRET_HEADER: "engine-dummy"},
    )

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "model_provider_endpoint_refused"
    assert time.monotonic() - started < 10, "a refused endpoint is not retried"
    assert {r["path"] for r in recorder.requests} == {"/go/proxy/v1/embeddings"}


# @scenario "A clustering endpoint whose name does not resolve is retried"
def test_a_name_that_does_not_resolve_is_not_a_permanent_refusal():
    from langevals_core.egress import EgressDestinationRefusedError
    from langevals_topic_clustering.refusals import is_refusal

    assert is_refusal(EgressDestinationRefusedError("private_address", "refused"))
    assert not is_refusal(EgressDestinationRefusedError("unresolvable_host", "no such host"))
