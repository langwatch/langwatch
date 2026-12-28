"""Unit coverage for ``langwatch.models``: each call reaches its gateway route
with the API key as a Bearer token, and the gateway address resolves the same
way the TypeScript SDK resolves it. Transport is an httpx.MockTransport.

Spec: specs/python-sdk/models-helper.feature
"""

import json
from typing import Any, Dict, List, Optional, Tuple

import httpx
import pytest

import langwatch.state as langwatch_state
from langwatch.api_errors import LangWatchApiError
from langwatch.models_facade import GatewayUrlRequiredError, ModelsFacade

CLOUD = "https://app.langwatch.ai"


def recorder(answer: Any, status: int = 200):
    calls: List[Tuple[str, str, Optional[str], Optional[Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append(
            (request.method, str(request.url), request.headers.get("authorization"), body)
        )
        return httpx.Response(status, json=answer)

    return handler, calls


def facade(handler, endpoint: str = CLOUD) -> ModelsFacade:
    return ModelsFacade(
        api_key="sk-lw-test",
        endpoint=endpoint,
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )


@pytest.fixture(autouse=True)
def no_gateway_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LANGWATCH_GATEWAY_URL", raising=False)


# @scenario "Listing the models returns each LangWatch model with its price"
def test_list_gets_models_from_the_gateway_with_the_key() -> None:
    data = [
        {
            "id": "langwatch/evals-preview",
            "object": "model",
            "created": 0,
            "owned_by": "langwatch",
            "pricing": {
                "is_average": False,
                "input_per_1m_tokens_usd": 0.37,
                "output_per_1m_tokens_usd": 0,
            },
        },
        {
            "id": "langwatch/pii-redaction-1",
            "object": "model",
            "created": 0,
            "owned_by": "langwatch",
            "pricing": {"is_average": False, "per_1m_characters_usd": 0.5},
        },
    ]
    handler, calls = recorder({"object": "list", "data": data})

    models = facade(handler).list()

    assert calls == [("GET", "https://gateway.langwatch.ai/v1/models", "Bearer sk-lw-test", None)]
    assert models == data


# @scenario "Deciding sends the model, the state and the questions to Decisions"
def test_decide_posts_model_state_as_input_and_questions() -> None:
    answer = {
        "object": "decision",
        "model": "langwatch/instant-preview",
        "answers": [{"type": "predicate", "name": "is_urgent", "probability": 0.91}],
    }
    handler, calls = recorder(answer)
    questions = [{"type": "predicate", "name": "is_urgent", "instructions": "The customer waits."}]

    result = facade(handler).decide("langwatch/instant-preview", "Where is my order?", questions)

    method, url, authorization, body = calls[0]
    assert authorization == "Bearer sk-lw-test"
    assert (method, url) == ("POST", "https://gateway.langwatch.ai/v1/decisions")
    assert body == {
        "model": "langwatch/instant-preview",
        "input": "Where is my order?",
        "questions": questions,
    }
    assert result == answer


# @scenario "Detecting personal data sends the text to the PII detect route"
def test_pii_detect_posts_the_text() -> None:
    answer = {"entities": [{"type": "EMAIL_ADDRESS", "start": 9, "end": 26}]}
    handler, calls = recorder(answer)

    result = facade(handler).pii.detect("Write to ada@example.com")

    method, url, authorization, body = calls[0]
    assert authorization == "Bearer sk-lw-test"
    assert (method, url) == ("POST", "https://gateway.langwatch.ai/v1/pii/detect")
    assert body == {"text": "Write to ada@example.com"}
    assert result == answer


# @scenario "Redacting personal data sends the text to the PII redact route"
def test_pii_redact_posts_the_text() -> None:
    answer = {"text": "Write to <EMAIL_ADDRESS>"}
    handler, calls = recorder(answer)

    result = facade(handler).pii.redact("Write to ada@example.com")

    method, url, authorization, body = calls[0]
    assert authorization == "Bearer sk-lw-test"
    assert (method, url) == ("POST", "https://gateway.langwatch.ai/v1/pii/redact")
    assert body == {"text": "Write to ada@example.com"}
    assert result == answer


# @scenario "A gateway refusal reaches the caller with its code and message"
def test_a_refusal_raises_with_status_code_and_message() -> None:
    handler, _ = recorder(
        {
            "error": {
                "type": "credits_exhausted",
                "code": "credits_exhausted",
                "message": "Your LangWatch organisation is out of model credits.",
            }
        },
        status=402,
    )

    with pytest.raises(LangWatchApiError) as raised:
        facade(handler).decide("langwatch/evals-preview", "x", [])

    assert raised.value.status == 402
    assert raised.value.code == "credits_exhausted"
    assert "Your LangWatch organisation is out of model credits." in str(raised.value)
    assert "plan" not in str(raised.value)


# @scenario "A charged call is sent once and never retried"
def test_a_failed_charged_call_is_sent_once() -> None:
    handler, calls = recorder({"error": {"type": "internal_error"}}, status=500)

    with pytest.raises(LangWatchApiError):
        facade(handler).decide("langwatch/evals-preview", "x", [])

    assert len(calls) == 1


# @scenario "LANGWATCH_GATEWAY_URL names the gateway"
def test_gateway_url_env_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LANGWATCH_GATEWAY_URL", "https://gateway.example.com/")
    handler, calls = recorder({"object": "list", "data": []})

    facade(handler, endpoint="https://langwatch.internal.example.com").list()

    assert calls[0][:2] == ("GET", "https://gateway.example.com/v1/models")


# @scenario "The Cloud endpoint uses the Cloud gateway and a local endpoint the local gateway"
@pytest.mark.parametrize(
    "endpoint,expected",
    [
        (CLOUD, "https://gateway.langwatch.ai/v1/models"),
        ("http://localhost:5560", "http://localhost:5563/v1/models"),
    ],
)
def test_gateway_follows_cloud_and_local_endpoints(endpoint: str, expected: str) -> None:
    handler, calls = recorder({"object": "list", "data": []})

    facade(handler, endpoint=endpoint).list()

    assert calls[0][:2] == ("GET", expected)


# @scenario "A self-hosted endpoint with no gateway address is refused before any call"
def test_self_hosted_endpoint_without_gateway_is_refused_before_any_call() -> None:
    handler, calls = recorder({"object": "list", "data": []})

    with pytest.raises(GatewayUrlRequiredError, match="LANGWATCH_GATEWAY_URL") as raised:
        facade(handler, endpoint="https://langwatch.internal.example.com").list()

    assert raised.value.code == "gateway_url_required"
    assert calls == []


# @scenario "langwatch.models is the helper even after its module was imported"
def test_langwatch_models_is_the_facade_even_after_its_module_is_imported() -> None:
    import langwatch
    import langwatch.models_facade  # noqa: F401

    try:
        assert isinstance(langwatch.models, ModelsFacade)
    finally:
        langwatch.__dict__.pop("models", None)


# @scenario "Listing the models returns each LangWatch model with its price"
def test_a_helper_built_without_a_key_reads_the_key_configured_later(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, calls = recorder({"object": "list", "data": []})
    helper = ModelsFacade(
        endpoint=CLOUD, http_client=httpx.Client(transport=httpx.MockTransport(handler))
    )
    # Configure the key the way the process holds it now: on the client setup() made, else the env.
    instance = langwatch_state.get_instance()
    if instance is None:
        monkeypatch.setenv("LANGWATCH_API_KEY", "sk-lw-configured-later")
    else:
        monkeypatch.setattr(instance, "api_key", "sk-lw-configured-later")

    helper.list()

    assert calls[0][2] == "Bearer sk-lw-configured-later"
