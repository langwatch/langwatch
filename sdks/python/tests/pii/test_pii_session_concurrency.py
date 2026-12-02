"""Concurrent calls on one session, and answers that leave texts out.

Calls on one session run one at a time, so two at once never get the same
number. An answer that does not cover every text raises, so nothing
unredacted reaches the model.
"""

import asyncio
import threading
from typing import Any

import pytest
from pii_fake_server import FakePiiServer, FakeRestClient

from langwatch.pii import PiiRedactionIncompleteError, PiiSession, wrap_openai


def make_session() -> tuple[FakePiiServer, PiiSession]:
    server = FakePiiServer()
    return server, PiiSession(rest_api_client=FakeRestClient(server))


def test_two_threads_on_one_session_get_different_numbers():
    server, session = make_session()
    server.delay = 0.05
    results: dict[str, list[str]] = {}

    def run(name: str) -> None:
        results[name] = session.redact_texts([f"{name} wrote"])

    threads = [
        threading.Thread(target=run, args=(name,)) for name in ("Alice Smith", "Bob Jones")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(text for answer in results.values() for text in answer) == [
        "[NAME_1] wrote",
        "[NAME_2] wrote",
    ]
    assert server.requests[0].get("mapping") is None
    assert server.requests[1]["mappingId"] == "pii_map_test1"
    assert len(server.requests[1]["mapping"]) == 1
    assert session.mapping_id == "pii_map_test1"
    assert session.restore("[NAME_1] and [NAME_2]") in (
        "Alice Smith and Bob Jones",
        "Bob Jones and Alice Smith",
    )


@pytest.mark.asyncio
async def test_two_async_calls_on_one_session_get_different_numbers():
    server, session = make_session()
    server.delay = 0.05

    alice, bob = await asyncio.gather(
        session.aredact_texts(["Alice Smith wrote"]),
        session.aredact_texts(["Bob Jones wrote"]),
    )

    assert alice == ["[NAME_1] wrote"]
    assert bob == ["[NAME_2] wrote"]
    assert server.requests[1]["mapping"] == {"[NAME_1]": "Alice Smith"}
    assert server.requests[1]["mappingId"] == "pii_map_test1"
    assert session.restore("[NAME_1] and [NAME_2]") == "Alice Smith and Bob Jones"


def test_an_answer_with_fewer_texts_raises_instead_of_sending_the_original():
    server, session = make_session()
    server.rewrite = lambda answer: {**answer, "texts": answer["texts"][:1]}

    with pytest.raises(PiiRedactionIncompleteError):
        session.redact_texts(["Alice Smith wrote", "Bob Jones wrote"])


@pytest.mark.asyncio
async def test_an_async_answer_without_texts_raises():
    server, session = make_session()
    server.rewrite = lambda answer: {k: v for k, v in answer.items() if k != "texts"}

    with pytest.raises(PiiRedactionIncompleteError):
        await session.aredact_texts(["Alice Smith wrote"])


def test_the_model_is_never_called_when_the_answer_leaves_texts_out():
    server, session = make_session()
    server.rewrite = lambda answer: {k: v for k, v in answer.items() if k != "texts"}
    calls: list[dict[str, Any]] = []

    class Completions:
        def create(self, **kwargs: Any) -> Any:
            calls.append(kwargs)
            raise AssertionError("the model must not be called")

    class Client:
        chat = type("Chat", (), {"completions": Completions()})()

    client = wrap_openai(Client(), session=session)
    with pytest.raises(PiiRedactionIncompleteError):
        client.chat.completions.create(
            model="m", messages=[{"role": "user", "content": "Hi, I am Alice Smith"}]
        )
    assert calls == []


def test_a_failed_call_does_not_block_the_next_one():
    server, session = make_session()
    server.rewrite = lambda answer: {k: v for k, v in answer.items() if k != "texts"}
    with pytest.raises(PiiRedactionIncompleteError):
        session.redact_texts(["Alice Smith wrote"])
    server.rewrite = None
    assert session.redact_texts(["Bob Jones wrote"]) == ["[NAME_2] wrote"]


@pytest.mark.asyncio
async def test_sync_and_async_callers_share_one_lock():
    server, session = make_session()
    server.delay = 0.05

    sync_answer, async_answer = await asyncio.gather(
        asyncio.to_thread(session.redact_texts, ["Alice Smith wrote"]),
        session.aredact_texts(["Bob Jones wrote"]),
    )

    assert sorted(sync_answer + async_answer) == ["[NAME_1] wrote", "[NAME_2] wrote"]
    assert server.requests[1]["mappingId"] == "pii_map_test1"
    assert len(server.requests[1]["mapping"]) == 1


def test_two_event_loops_on_one_session_get_different_numbers():
    server, session = make_session()
    server.delay = 0.05
    results: list[list[str]] = []

    def run(text: str) -> None:
        results.append(asyncio.run(session.aredact_texts([text])))

    threads = [
        threading.Thread(target=run, args=(text,))
        for text in ("Alice Smith wrote", "Bob Jones wrote")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(text for answer in results for text in answer) == [
        "[NAME_1] wrote",
        "[NAME_2] wrote",
    ]


@pytest.mark.asyncio
async def test_a_cancelled_waiter_does_not_keep_the_lock():
    server, session = make_session()
    server.delay = 0.1
    first = asyncio.create_task(session.aredact_texts(["Alice Smith wrote"]))
    await asyncio.sleep(0.01)
    waiter = asyncio.create_task(session.aredact_texts(["Bob Jones wrote"]))
    await asyncio.sleep(0.01)
    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter
    await first

    assert await asyncio.wait_for(session.aredact_texts(["Bob Jones wrote"]), 2) == [
        "[NAME_2] wrote"
    ]
