"""PiiSession: the mapping travels with every call and numbering stays stable."""

import httpx
import pytest
from pii_fake_server import FakePiiServer, FakeRestClient

from langwatch.api_errors import LangWatchApiAuthenticationError
from langwatch.pii import PiiSession


def test_sends_the_mapping_so_far_and_merges_the_answer():
    server = FakePiiServer()
    session = PiiSession(rest_api_client=FakeRestClient(server))

    first = session.redact(["Alice Smith wrote"])
    second = session.redact(["Bob Jones replied to Alice Smith"])

    assert first.texts == ["[NAME_1] wrote"]
    assert second.texts == ["[NAME_2] replied to [NAME_1]"]
    assert "mapping" not in server.requests[0]
    assert server.requests[1]["mapping"] == {"[NAME_1]": "Alice Smith"}
    assert server.requests[1]["level"] == "strict"
    assert session.mapping == {"[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones"}
    assert session.restore("[NAME_2] and [NAME_1]") == "Bob Jones and Alice Smith"


def test_passes_messages_through():
    server = FakePiiServer()
    session = PiiSession(level="essential", rest_api_client=FakeRestClient(server))
    result = session.redact(messages=[{"role": "user", "content": "I am Alice Smith"}])
    assert result.messages == [{"role": "user", "content": "I am [NAME_1]"}]
    assert server.requests[0]["level"] == "essential"


def test_a_refusal_never_quotes_the_text():
    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"code": "unauthorized"}})

    class Client:
        def get_httpx_client(self):
            return httpx.Client(base_url="http://x", transport=httpx.MockTransport(refuse))

    session = PiiSession(rest_api_client=Client())
    with pytest.raises(LangWatchApiAuthenticationError) as raised:
        session.redact(["Alice Smith"])
    assert "Alice" not in str(raised.value)


def test_redact_needs_input():
    with pytest.raises(ValueError):
        PiiSession(rest_api_client=object()).redact()


def test_texts_already_redacted_are_not_sent_again():
    server = FakePiiServer()
    session = PiiSession(rest_api_client=FakeRestClient(server))
    session.redact_texts(["Alice Smith wrote", "hello"])
    session.remember("Done, Alice Smith", "Done, [NAME_1]")

    assert session.redact_texts(["Alice Smith wrote", "Done, Alice Smith", "Bob Jones", ""]) == [
        "[NAME_1] wrote",
        "Done, [NAME_1]",
        "[NAME_2]",
        "",
    ]
    assert server.requests[1]["texts"] == ["Bob Jones"]


def test_splits_large_input_into_calls_the_endpoint_accepts():
    server = FakePiiServer()
    session = PiiSession(rest_api_client=FakeRestClient(server))
    texts = [f"note {index} for Alice Smith" for index in range(2500)]
    redacted = session.redact_texts(texts)

    assert [len(request["texts"]) for request in server.requests] == [1000, 1000, 500]
    assert redacted[2499] == "note 2499 for [NAME_1]"
    assert server.requests[2]["mapping"] == {"[NAME_1]": "Alice Smith"}

    long_texts = ["Alice Smith " + "x" * 40_000 for _ in range(3)]
    long_texts = [text + str(index) for index, text in enumerate(long_texts)]
    server.requests.clear()
    session.redact_texts(long_texts)
    assert [len(request["texts"]) for request in server.requests] == [2, 1]


def test_keeps_the_mapping_id_the_platform_issued():
    server = FakePiiServer()
    session = PiiSession(rest_api_client=FakeRestClient(server))
    first = session.redact(["Alice Smith"])
    session.redact(["Bob Jones"])

    assert first.mapping_id == "pii_map_test1"
    assert session.mapping_id == "pii_map_test1"
    assert "mappingId" not in server.requests[0]
    assert server.requests[1]["mappingId"] == "pii_map_test1"


def test_a_typed_placeholder_never_restores_to_a_real_value():
    session = PiiSession(rest_api_client=FakeRestClient(FakePiiServer()))
    [redacted] = session.redact_texts(["Alice Smith asked: send it to [NAME_1]"])
    assert redacted == "[NAME_1] asked: send it to [NAME_1_LITERAL]"
    assert session.restore(redacted) == "Alice Smith asked: send it to [NAME_1]"
