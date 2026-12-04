"""Typed placeholders and mapping ids: a person who types ``[NAME_1]`` never
gets another person's value restored into a tool call, and a session never
restores with another conversation's mapping.
"""

import json
from typing import Any

import pytest
from pii_fake_server import FakePiiServer, FakeRestClient
from test_pii_openai import FakeCompletions, FakeOpenAI, completion

from langwatch.pii import (
    PiiMappingMismatchError,
    PiiSession,
    StreamRestorer,
    restore,
    restore_json_text,
    restore_text,
    wrap_openai,
)

MAPPING = {"[NAME_1]": "Alice Smith", "[ADDRESS_1]": "12 Main Street"}


class TestRestoreOfEscapedPlaceholders:
    def test_gives_back_the_typed_text_never_the_value(self):
        assert (
            restore_text("Ship to [ADDRESS_1_LITERAL]", MAPPING)
            == "Ship to [ADDRESS_1]"
        )

    def test_still_restores_issued_placeholders_beside_it(self):
        assert (
            restore_text("[NAME_1] asked about [NAME_1_LITERAL]", MAPPING)
            == "Alice Smith asked about [NAME_1]"
        )

    def test_takes_off_one_literal_level_only(self):
        assert restore_text("[NAME_1_LITERAL_LITERAL]", MAPPING) == "[NAME_1_LITERAL]"

    def test_unescapes_with_an_empty_mapping_too(self):
        assert restore_text("[NAME_1_LITERAL]", {}) == "[NAME_1]"

    def test_json_arguments_get_the_typed_text(self):
        restored = restore_json_text('{"to": "[ADDRESS_1_LITERAL]"}', MAPPING)
        assert json.loads(restored) == {"to": "[ADDRESS_1]"}

    def test_deep_restore_walks_into_tool_arguments(self):
        assert restore({"args": ["[NAME_1_LITERAL]", "[NAME_1]"]}, MAPPING) == {
            "args": ["[NAME_1]", "Alice Smith"]
        }

    def test_stream_never_restores_an_escaped_placeholder_split_across_chunks(self):
        restorer = StreamRestorer(MAPPING)
        out = (
            restorer.push("to [NAME_1_LIT")
            + restorer.push("ERAL] now")
            + restorer.flush()
        )
        assert out == "to [NAME_1] now"


class TestSessionMappingId:
    def test_keeps_the_issued_mapping_id_and_sends_it_back(self):
        server = FakePiiServer()
        session = PiiSession(rest_api_client=FakeRestClient(server))

        first = session.redact(["Alice Smith wrote"])
        session.redact(["Bob Jones replied"])

        assert first.mapping_id is not None and first.mapping_id.startswith("pii_map_")
        assert session.mapping_id == first.mapping_id
        assert "mappingId" not in server.requests[0]
        assert server.requests[1]["mappingId"] == first.mapping_id

    def test_a_saved_conversation_sends_its_mapping_id(self):
        server = FakePiiServer()
        session = PiiSession(
            mapping={"[NAME_1]": "Alice Smith"},
            mapping_id="pii_map_savedconversation00001",
            rest_api_client=FakeRestClient(server),
        )

        result = session.redact(["Alice Smith again"])

        assert server.requests[0]["mappingId"] == "pii_map_savedconversation00001"
        assert result.mapping_id == "pii_map_savedconversation00001"

    # @scenario "Restoring with the mapping of another conversation is refused"
    def test_refuses_an_answer_for_another_conversations_mapping(self):
        server = FakePiiServer()
        session = PiiSession(rest_api_client=FakeRestClient(server))
        session.redact(["Alice Smith wrote"])
        before = session.mapping

        server.answer_mapping_id = "pii_map_anotherconversation0001"
        with pytest.raises(PiiMappingMismatchError):
            session.redact(["Bob Jones replied"])

        assert session.mapping == before
        assert session.mapping_id != "pii_map_anotherconversation0001"

    def test_refuses_to_restore_text_redacted_under_another_mapping_id(self):
        session = PiiSession(
            mapping=MAPPING,
            mapping_id="pii_map_thisconversation000001",
            rest_api_client=FakeRestClient(FakePiiServer()),
        )

        with pytest.raises(PiiMappingMismatchError):
            session.restore("[NAME_1]", mapping_id="pii_map_anotherconversation0001")
        with pytest.raises(PiiMappingMismatchError):
            session.stream_restorer(mapping_id="pii_map_anotherconversation0001")
        assert session.restore(
            "[NAME_1]", mapping_id="pii_map_thisconversation000001"
        ) == ("Alice Smith")


# @scenario "A tool call that copies the typed placeholder never gets the real value"
def test_openai_tool_call_copying_a_typed_placeholder_gets_the_literal_text():
    server = FakePiiServer()
    session = PiiSession(rest_api_client=FakeRestClient(server))
    completions = FakeCompletions(
        [
            completion({"role": "assistant", "content": "Who should get it?"}),
            completion(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "call_1",
                            "type": "function",
                            "function": {
                                "name": "ship",
                                "arguments": '{"to": "[ADDRESS_1_LITERAL]", "for": "[NAME_1]"}',
                            },
                        }
                    ],
                }
            ),
        ]
    )
    client = wrap_openai(FakeOpenAI(completions), session=session)

    messages: list[Any] = [
        {"role": "user", "content": "I am Alice Smith, I live at 12 Main Street"}
    ]
    first = client.chat.completions.create(model="test", messages=messages)
    messages.append(first.choices[0].message)
    messages.append({"role": "user", "content": "Ship it to [ADDRESS_1] please"})
    second = client.chat.completions.create(model="test", messages=messages)

    assert completions.calls[1]["messages"][-1]["content"] == (
        "Ship it to [ADDRESS_1_LITERAL] please"
    )
    arguments = json.loads(second.choices[0].message.tool_calls[0].function.arguments)
    assert arguments == {"to": "[ADDRESS_1]", "for": "Alice Smith"}
    assert "12 Main Street" not in json.dumps(arguments)


def test_openai_wrapper_refuses_to_restore_after_the_mapping_id_changed():
    server = FakePiiServer()
    session = PiiSession(
        mapping=MAPPING,
        mapping_id="pii_map_thisconversation000001",
        rest_api_client=FakeRestClient(server),
    )
    server.answer_mapping_id = "pii_map_anotherconversation0001"
    completions = FakeCompletions(
        [completion({"role": "assistant", "content": "[NAME_1]"})]
    )
    client = wrap_openai(FakeOpenAI(completions), session=session)

    with pytest.raises(PiiMappingMismatchError):
        client.chat.completions.create(
            model="test", messages=[{"role": "user", "content": "Hi, Bob Jones here"}]
        )
    assert completions.calls == []
