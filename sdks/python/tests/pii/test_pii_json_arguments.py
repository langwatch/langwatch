"""JSON tool arguments with personal data in keys and numbers.

Each string, key and number is redacted on its own, so the JSON sent to the
model stays valid: a redacted number becomes a JSON string. The mapping holds
text only, so restoring gives the number back as a string.
"""

import json
from typing import Any

from openai.types.chat import ChatCompletion
from pii_fake_server import FakePiiServer, FakeRestClient

from langwatch.pii import PiiSession, wrap_openai


def make_session() -> tuple[FakePiiServer, PiiSession]:
    server = FakePiiServer()
    return server, PiiSession(rest_api_client=FakeRestClient(server))


def completion(message: dict[str, Any]) -> ChatCompletion:
    return ChatCompletion.model_validate(
        {
            "id": "c1",
            "object": "chat.completion",
            "created": 0,
            "model": "m",
            "choices": [{"index": 0, "finish_reason": "stop", "message": message}],
        }
    )


class Completions:
    def __init__(self, answers: list[Any]) -> None:
        self.answers = answers
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return self.answers.pop(0)


def client_with(completions: Completions) -> Any:
    return type("Client", (), {"chat": type("Chat", (), {"completions": completions})()})()


def test_history_arguments_stay_valid_json_with_keys_and_numbers_redacted():
    server, session = make_session()
    completions = Completions([completion({"role": "assistant", "content": "ok"})])
    client = wrap_openai(client_with(completions), session=session)

    client.chat.completions.create(
        model="m",
        messages=[
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "c1",
                        "type": "function",
                        "function": {
                            "name": "save",
                            "arguments": '{"Alice Smith": {"phone": 5551234, "age": 41}}',
                        },
                    }
                ],
            }
        ],
    )

    sent = completions.calls[0]["messages"][0]["tool_calls"][0]["function"]["arguments"]
    assert sent == '{"[NAME_1]": {"phone": "[PHONE_1]", "age": 41}}'
    assert json.loads(sent) == {"[NAME_1]": {"phone": "[PHONE_1]", "age": 41}}
    assert server.requests[0]["texts"] == ["Alice Smith", "phone", "5551234", "age", "41"]


def test_a_multi_line_value_reaches_the_tool_with_a_real_line_break():
    server, session = make_session()
    completions = Completions(
        [
            completion(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "c2",
                            "type": "function",
                            "function": {"name": "ship", "arguments": '{"address":"[ADDRESS_1]"}'},
                        }
                    ],
                }
            )
        ]
    )
    client = wrap_openai(client_with(completions), session=session)

    answer = client.chat.completions.create(
        model="m",
        messages=[
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "c1",
                        "type": "function",
                        "function": {
                            "name": "ship",
                            "arguments": '{"address":"1 Main St\\nSpringfield"}',
                        },
                    }
                ],
            }
        ],
    )

    sent = completions.calls[0]["messages"][0]["tool_calls"][0]["function"]["arguments"]
    assert sent == '{"address":"[ADDRESS_1]"}'
    arguments = answer.choices[0].message.tool_calls[0].function.arguments
    assert json.loads(arguments) == {"address": "1 Main St\nSpringfield"}


def test_restore_gives_a_placeholder_key_back_in_parsed_output():
    _, session = make_session()
    session.redact_texts(["alice@acme.com"])
    assert session.restore({"cc": {"[EMAIL_1]": True}}) == {"cc": {"alice@acme.com": True}}


def test_restore_gives_keys_back_and_a_redacted_number_as_a_string():
    _, session = make_session()
    session.redact_texts(["Alice Smith", "5551234"])
    completions = Completions(
        [
            completion(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "c2",
                            "type": "function",
                            "function": {
                                "name": "save",
                                "arguments": '{"[NAME_1]":{"phone":"[PHONE_1]"}}',
                            },
                        }
                    ],
                }
            )
        ]
    )
    client = wrap_openai(client_with(completions), session=session)

    answer = client.chat.completions.create(model="m", messages=[])

    arguments = answer.choices[0].message.tool_calls[0].function.arguments
    assert json.loads(arguments) == {"Alice Smith": {"phone": "5551234"}}
    assert session.restore({"[NAME_1]": {"phone": "[PHONE_1]"}}) == {
        "Alice Smith": {"phone": "5551234"}
    }
