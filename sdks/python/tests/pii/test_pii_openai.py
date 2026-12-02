"""wrap_openai: the model sees placeholders, the app sees real values.

The redact endpoint is a fake (pii_fake_server) and so is the model, so the
test asserts on what each side received.
"""

import json
from typing import Any

import pytest
from openai.types.chat import ChatCompletion, ChatCompletionChunk
from pii_fake_server import FakePiiServer, FakeRestClient

from langwatch.pii import PiiSession, wrap_openai


def completion(message: dict[str, Any]) -> ChatCompletion:
    return ChatCompletion.model_validate(
        {
            "id": "c1",
            "object": "chat.completion",
            "created": 0,
            "model": "test",
            "choices": [{"index": 0, "finish_reason": "stop", "message": message}],
        }
    )


def chunk(delta: dict[str, Any], finish_reason: Any = None) -> ChatCompletionChunk:
    return ChatCompletionChunk.model_validate(
        {
            "id": "c1",
            "object": "chat.completion.chunk",
            "created": 0,
            "model": "test",
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}],
        }
    )


class FakeCompletions:
    def __init__(self, answers: list[Any]) -> None:
        self.answers = answers
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return self.answers.pop(0)


class FakeAsyncCompletions(FakeCompletions):
    async def create(self, **kwargs: Any) -> Any:  # type: ignore[override]
        self.calls.append(kwargs)
        return self.answers.pop(0)


class FakeOpenAI:
    def __init__(self, completions: FakeCompletions) -> None:
        self.chat = type("Chat", (), {"completions": completions})()
        self.api_key = "sk-test"


@pytest.fixture
def server() -> FakePiiServer:
    return FakePiiServer()


@pytest.fixture
def session(server: FakePiiServer) -> PiiSession:
    return PiiSession(rest_api_client=FakeRestClient(server))


def sent_text(call: dict[str, Any]) -> str:
    return json.dumps(call["messages"])


def test_tool_loop_redacts_outgoing_and_restores_incoming(session: PiiSession):
    completions = FakeCompletions(
        [
            completion(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "call_1",
                            "type": "function",
                            "function": {
                                "name": "send_email",
                                "arguments": '{"to": "[EMAIL_1]", "name": "[NAME_1]"}',
                            },
                        }
                    ],
                }
            ),
            completion({"role": "assistant", "content": "Done, [NAME_1] got the welcome mail."}),
        ]
    )
    client = wrap_openai(FakeOpenAI(completions), session=session)
    assert client.api_key == "sk-test"

    messages: list[Any] = [
        {"role": "system", "content": "You send emails."},
        {"role": "user", "content": "Send a welcome mail to Alice Smith at alice@acme.com"},
    ]
    first = client.chat.completions.create(model="test", messages=messages)

    assert "Alice Smith" not in sent_text(completions.calls[0])
    assert "alice@acme.com" not in sent_text(completions.calls[0])
    assert completions.calls[0]["messages"][1]["content"] == "Send a welcome mail to [NAME_1] at [EMAIL_1]"
    assert messages[1]["content"].endswith("alice@acme.com")

    tool_call = first.choices[0].message.tool_calls[0]
    arguments = json.loads(tool_call.function.arguments)
    assert arguments == {"to": "alice@acme.com", "name": "Alice Smith"}

    messages.append(first.choices[0].message)
    messages.append(
        {"role": "tool", "tool_call_id": "call_1", "content": "Sent to alice@acme.com"}
    )
    second = client.chat.completions.create(model="test", messages=messages)

    second_sent = completions.calls[1]["messages"]
    assert "alice@acme.com" not in sent_text(completions.calls[1])
    assert json.loads(second_sent[2]["tool_calls"][0]["function"]["arguments"]) == {
        "to": "[EMAIL_1]",
        "name": "[NAME_1]",
    }
    assert second_sent[3]["content"] == "Sent to [EMAIL_1]"
    assert second.choices[0].message.content == "Done, Alice Smith got the welcome mail."


def test_stream_restores_content_without_splitting_placeholders(session: PiiSession):
    session.redact_texts(["Alice Smith"])
    stream = [
        chunk({"role": "assistant", "content": "Hi [NA"}),
        chunk({"content": "ME_1], wel"}),
        chunk({"content": "come"}),
        chunk({}, finish_reason="stop"),
    ]
    client = wrap_openai(FakeOpenAI(FakeCompletions([iter(stream)])), session=session)

    pieces = [
        part.choices[0].delta.content or ""
        for part in client.chat.completions.create(
            model="test", messages=[{"role": "user", "content": "Greet Alice Smith"}], stream=True
        )
    ]
    assert "".join(pieces) == "Hi Alice Smith, welcome"
    assert all("[NA" not in piece for piece in pieces)


def test_stream_restores_tool_call_argument_deltas(session: PiiSession):
    session.redact_texts(["Bob Jones"])
    stream = [
        chunk(
            {
                "tool_calls": [
                    {"index": 0, "id": "c", "type": "function", "function": {"name": "f", "arguments": '{"to": "[NAM'}}
                ]
            }
        ),
        chunk({"tool_calls": [{"index": 0, "function": {"arguments": 'E_1]"}'}}]}),
        chunk({}, finish_reason="tool_calls"),
    ]
    client = wrap_openai(FakeOpenAI(FakeCompletions([iter(stream)])), session=session)
    arguments = "".join(
        call.function.arguments or ""
        for part in client.chat.completions.create(model="test", messages=[], stream=True)
        for call in part.choices[0].delta.tool_calls or []
    )
    assert json.loads(arguments) == {"to": "Bob Jones"}


@pytest.mark.asyncio
async def test_async_client_is_wrapped_the_same_way(session: PiiSession):
    completions = FakeAsyncCompletions(
        [completion({"role": "assistant", "content": "[NAME_1] lives at [ADDRESS_1]"})]
    )
    client = wrap_openai(FakeOpenAI(completions), session=session)
    answer = await client.chat.completions.create(
        model="test",
        messages=[{"role": "user", "content": "Where does Alice Smith live? 12 Main Street?"}],
    )
    assert completions.calls[0]["messages"][0]["content"] == "Where does [NAME_1] live? [ADDRESS_1]?"
    assert answer.choices[0].message.content == "Alice Smith lives at 12 Main Street"
