"""wrap_openai around the real OpenAI client, with only HTTP doubled.

``parse`` is redacted and restored, and every endpoint the wrapper does not
redact raises before anything is sent.
"""

import json
from typing import Any

import httpx
import openai
import pytest
from pii_fake_server import FakePiiServer, FakeRestClient
from pydantic import BaseModel

from langwatch.pii import PiiSession, PiiUncoveredEndpointError, wrap_openai


class Mail(BaseModel):
    to: str
    name: str


def completion(content: str) -> dict[str, Any]:
    return {
        "id": "c1",
        "object": "chat.completion",
        "created": 0,
        "model": "m",
        "choices": [
            {
                "index": 0,
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": content, "refusal": None},
            }
        ],
    }


def model_double(answers: list[dict[str, Any]]) -> tuple[openai.OpenAI, list[dict[str, Any]]]:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json=answers.pop(0))

    client = openai.OpenAI(
        api_key="sk-test",
        base_url="http://model.test/v1",
        max_retries=0,
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    return client, bodies


def redacted_session() -> PiiSession:
    session = PiiSession(rest_api_client=FakeRestClient(FakePiiServer()))
    session.redact_texts(["Alice Smith alice@acme.com"])
    return session


USER = [{"role": "user", "content": "Mail Alice Smith at alice@acme.com"}]


def test_parse_redacts_and_restores_the_parsed_output():
    raw, bodies = model_double([completion('{"to": "[EMAIL_1]", "name": "[NAME_1]"}')])
    client = wrap_openai(raw, session=redacted_session())

    result = client.chat.completions.parse(model="m", messages=USER, response_format=Mail)

    assert bodies[0]["messages"][0]["content"] == "Mail [NAME_1] at [EMAIL_1]"
    parsed = result.choices[0].message.parsed
    assert isinstance(parsed, Mail)
    assert parsed == Mail(to="alice@acme.com", name="Alice Smith")
    assert json.loads(result.choices[0].message.content or "") == {
        "to": "alice@acme.com",
        "name": "Alice Smith",
    }


def test_endpoints_it_does_not_redact_raise_before_sending():
    raw, bodies = model_double([])
    client = wrap_openai(raw, session=redacted_session())

    with pytest.raises(PiiUncoveredEndpointError):
        client.responses.create(model="m", input="Mail Alice Smith")
    with pytest.raises(PiiUncoveredEndpointError):
        client.embeddings.create(model="m", input="Alice Smith")
    with pytest.raises(PiiUncoveredEndpointError):
        client.chat.completions.stream(model="m", messages=USER)
    with pytest.raises(PiiUncoveredEndpointError):
        client.chat.completions.with_raw_response.create(model="m", messages=USER)
    with pytest.raises(PiiUncoveredEndpointError):
        client.with_raw_response.chat.completions.create(model="m", messages=USER)
    with pytest.raises(PiiUncoveredEndpointError):
        client.chat.with_raw_response.completions.create(model="m", messages=USER)
    with pytest.raises(PiiUncoveredEndpointError):
        client.chat.with_streaming_response.completions.create(model="m", messages=USER)
    assert bodies == []


def test_denies_by_default_other_namespaces_and_raw_request_methods():
    raw, bodies = model_double([])
    client = wrap_openai(raw, session=redacted_session())
    body = {"messages": USER}

    calls = {
        "fine_tuning.jobs.create": lambda: client.fine_tuning.jobs.create(
            model="m", training_file="f"
        ),
        "evals.create": lambda: client.evals.create(name="x"),
        "batches.create": lambda: client.batches.create(
            input_file_id="f", endpoint="/v1/chat/completions", completion_window="24h"
        ),
        "files.create": lambda: client.files.create(file=b"x", purpose="batch"),
        "post": lambda: client.post("/chat/completions", body=body, cast_to=dict),
        "request": lambda: client.request(dict, None),
        "get": lambda: client.get("/chat/completions", cast_to=dict),
        "put": lambda: client.put("/x", body=body, cast_to=dict),
        "patch": lambda: client.patch("/x", body=body, cast_to=dict),
        "delete": lambda: client.delete("/x", cast_to=dict),
        "chat.completions.list": lambda: client.chat.completions.list(),
        "chat.completions.messages": lambda: client.chat.completions.messages.list("c1"),
    }
    for name, call in calls.items():
        with pytest.raises(PiiUncoveredEndpointError):
            call()
            pytest.fail(f"{name} was sent")
    assert bodies == []


def test_passes_models_and_plain_values_through():
    raw, _ = model_double([])
    client = wrap_openai(raw, session=redacted_session())

    assert client.models is raw.models
    assert client.api_key == "sk-test"
    assert str(client.base_url) == "http://model.test/v1/"
    assert client.max_retries == 0


def test_a_client_made_with_with_options_stays_wrapped():
    raw, bodies = model_double([completion("Mailed [NAME_1]")])
    client = wrap_openai(raw, session=redacted_session()).with_options(timeout=5)

    result = client.chat.completions.create(model="m", messages=USER)

    assert bodies[0]["messages"][0]["content"] == "Mail [NAME_1] at [EMAIL_1]"
    assert result.choices[0].message.content == "Mailed Alice Smith"
    with pytest.raises(PiiUncoveredEndpointError):
        client.responses.create(model="m", input="x")
