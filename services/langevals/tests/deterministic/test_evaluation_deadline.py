"""Regression tests for the gate slot a stuck evaluation used to hold forever.

The gate bounds how many evaluations run at once. A ticket is taken when a
request is admitted and given back when its batch returns, so an evaluation
that never returns keeps its ticket for the life of the process. Enough of
them and every later request waits out the queue timeout and gets
"Evaluation queue is full", including requests that would have finished in a
second. Nothing reclaims the slots, so the process stays wedged until it is
restarted.

An evaluation waits on a model call over the network. That call can hang, so
the fix is a deadline: a batch stops waiting, reports the entries that did not
finish as errors, and gives its ticket back. The stuck work is abandoned, not
waited on.

These tests drive the real ASGI app in-process and never touch a provider:
the evaluator's `evaluate` blocks on an Event the test controls, which is what
a hung socket looks like from here.
"""

import asyncio
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import httpx
import pytest
from openai import APITimeoutError

# Same import guard as the other server tests (see test_server_concurrency):
# `langevals.server` reads sys.argv and DISABLE_EVALUATORS_PRELOAD at import
# time, and both are restored right after. The evaluator selection must match
# the other files exactly, because only the first of them that pytest collects
# actually imports the module and the rest inherit whatever it loaded.
_original_argv = sys.argv
_original_preload = os.environ.get("DISABLE_EVALUATORS_PRELOAD")
sys.argv = ["server.py", "--only", "langevals,ragas"]
os.environ["DISABLE_EVALUATORS_PRELOAD"] = "1"
try:
    from langevals import server
finally:
    sys.argv = _original_argv
    if _original_preload is None:
        os.environ.pop("DISABLE_EVALUATORS_PRELOAD", None)
    else:
        os.environ["DISABLE_EVALUATORS_PRELOAD"] = _original_preload

# The server captured original_env while the temporary preload flag was set,
# and the drift tripwire compares against that snapshot. Rebase it on the
# clean environment so the flag cannot read as drift.
server.original_env = os.environ.copy()


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def hanging_exact_match(monkeypatch):
    """An evaluator whose call never returns until the test lets it.

    Released in teardown so the abandoned worker threads do not outlive the
    test, which is the one thing the server itself cannot do: it has no way to
    interrupt a thread parked in a socket read.
    """
    from langevals_langevals.exact_match import ExactMatchEvaluator

    release = threading.Event()
    entered = threading.Semaphore(0)
    # Bound before the patch. Reading the attribute inside the double would
    # read the double itself, and the released thread would recurse into it
    # until it ran out of stack instead of scoring the entry.
    real_evaluate = ExactMatchEvaluator.evaluate

    def hanging_evaluate(self, entry):
        entered.release()
        release.wait()
        return real_evaluate(self, entry)

    monkeypatch.setattr(ExactMatchEvaluator, "evaluate", hanging_evaluate)
    try:
        yield entered
    finally:
        release.set()


def evaluation_request() -> dict:
    return {"data": [{"output": "42", "expected_output": "42"}], "settings": {}}


EXACT_MATCH_URL = "http://test/langevals/exact_match/evaluate"


# @scenario "A stuck evaluation gives its gate slot back"
@pytest.mark.anyio
async def test_a_stuck_evaluation_gives_its_gate_slot_back(
    hanging_exact_match, monkeypatch
):
    """The whole point: a hung evaluation must not wedge the process.

    One slot, one stuck request, and a second request already queued behind
    it. Without a deadline the second waits out the queue timeout and 503s,
    and every request after it does too. With one, the stuck batch gives up
    and the caller in the queue is admitted.
    """
    monkeypatch.setattr(server, "EVALUATION_TIMEOUT_SECONDS", 0.5)
    gate = server.EvaluationGate(max_concurrent=1, timeout_seconds=5)
    monkeypatch.setattr(server, "evaluation_gate", gate)

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        stuck = asyncio.ensure_future(
            client.post(EXACT_MATCH_URL, json=evaluation_request())
        )
        # Queue the follow-up only once the stuck evaluation really holds the
        # only slot. Sending it first would let it take the slot itself and
        # the 200 below would prove nothing about the queue.
        await asyncio.to_thread(hanging_exact_match.acquire)
        assert gate.active_evaluations == 1

        follow_up = await client.post(EXACT_MATCH_URL, json=evaluation_request())
        stuck_response = await stuck

    # 503 here is the wedge: the queue timeout ran out while the stuck request
    # still held the slot.
    assert follow_up.status_code == 200
    assert stuck_response.status_code == 200
    assert gate.active_evaluations == 0


# @scenario "An entry that ran out of time is reported as an error"
@pytest.mark.anyio
async def test_an_entry_that_ran_out_of_time_is_reported_as_an_error(
    hanging_exact_match, monkeypatch
):
    """The caller is told what happened, per entry, instead of being hung."""
    monkeypatch.setattr(server, "EVALUATION_TIMEOUT_SECONDS", 0.5)

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(EXACT_MATCH_URL, json=evaluation_request())

    assert response.status_code == 200
    [result] = response.json()
    assert result["status"] == "error"
    assert result["error_type"] == "EvaluationTimeout"


# @scenario "A batch that finishes in time is untouched"
@pytest.mark.anyio
async def test_a_batch_that_finishes_in_time_is_untouched(monkeypatch):
    """The deadline only ever fires on work that overran it."""
    monkeypatch.setattr(server, "EVALUATION_TIMEOUT_SECONDS", 30)

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(EXACT_MATCH_URL, json=evaluation_request())

    assert response.status_code == 200
    [result] = response.json()
    assert result["status"] == "processed"


# @scenario "Every evaluator accepts the arguments the server calls it with"
def test_every_evaluator_accepts_the_arguments_the_server_calls_it_with():
    """One endpoint calls every evaluator, so one signature has to fit them all.

    An evaluator that batches differently may override `evaluate_batch`. A
    narrower override still imports and still loads, and only fails when a
    customer calls that one evaluator, as a 500 with a TypeError. Bind the
    server's own call against each signature instead of waiting for that.
    """
    import inspect

    from langevals_core.base_evaluator import BaseEvaluator

    checked = 0
    for evaluator_package in server.load_evaluator_packages().values():
        for evaluator_cls in server.get_evaluator_classes(evaluator_package):
            signature = inspect.signature(evaluator_cls.evaluate_batch)
            signature.bind(
                evaluator_cls,
                [],
                max_evaluations_in_parallel=server.MAX_EVALUATIONS_IN_PARALLEL,
                max_seconds=server.EVALUATION_TIMEOUT_SECONDS,
            )
            checked += 1

    assert checked > 0, "no evaluators loaded, so this proved nothing"
    # The base class is what the overrides have to stay compatible with.
    inspect.signature(BaseEvaluator.evaluate_batch).bind(
        None, [], max_evaluations_in_parallel=1, max_seconds=1.0
    )

    # And the bind really does reject a narrow override, so a green run above
    # means the signatures fit rather than that nothing was checked. This is
    # the shape the moderation evaluator carried, which the server could not
    # call at all.
    def narrow_override(self, data, index=0):
        raise NotImplementedError

    with pytest.raises(TypeError):
        inspect.signature(narrow_override).bind(
            None, [], max_evaluations_in_parallel=1, max_seconds=1.0
        )


# @scenario "An evaluator that batches its own way still stops at the deadline"
def test_an_evaluator_that_batches_its_own_way_stops_at_the_deadline(monkeypatch):
    """Accepting `max_seconds` is not the same as honoring it.

    The moderation evaluator sends the whole batch in two calls of its own
    rather than one per entry, so the base class deadline never runs for it.
    A call that stalls holds the gate slot for as long as the socket stays
    open unless this override bounds it itself.
    """
    from langevals_openai.moderation import (
        OpenAIModerationEntry,
        OpenAIModerationEvaluator,
    )

    # What an unbounded call against a dead provider costs. Far enough above
    # the deadline below that `elapsed` can tell the two apart.
    UNBOUNDED_STALL_SECONDS = 5.0
    bounds: list[float | None] = []

    class StallingModerations:
        """Answers no sooner than the bound it was given, then gives up.

        A real socket read returns nothing until the timeout expires, so the
        wait has to be here for the elapsed assertion to measure anything. A
        call made with no bound at all stalls for the full five seconds, which
        is what makes that assertion fail if the deadline stops being passed.
        """

        def __init__(self, bound: float | None):
            self._bound = bound

        def create(self, input):
            time.sleep(self._bound if self._bound is not None else UNBOUNDED_STALL_SECONDS)
            raise APITimeoutError(request=httpx.Request("POST", "http://test"))

    class StallingClient:
        moderations = StallingModerations(bound=None)

        def with_options(self, timeout):
            bounds.append(timeout)
            return SimpleNamespace(moderations=StallingModerations(bound=timeout))

    monkeypatch.setattr(
        "langevals_openai.moderation.OpenAI", lambda **kwargs: StallingClient()
    )

    evaluator = OpenAIModerationEvaluator(env={"OPENAI_API_KEY": "sk-test"})
    started = time.monotonic()
    results = evaluator.evaluate_batch(
        [
            OpenAIModerationEntry(input="hello", output="hi"),
            OpenAIModerationEntry(input="bye", output="see you"),
        ],
        max_seconds=0.5,
    )
    elapsed = time.monotonic() - started

    # One answer per entry, every one of them the timeout error.
    assert len(results) == 2
    assert [result.error_type for result in results] == [
        "EvaluationTimeout",
        "EvaluationTimeout",
    ]
    # The bound really was handed to the call rather than only computed.
    assert bounds and all(0 < bound <= 0.5 for bound in bounds)
    # And the stalling call was cut off at the bound rather than waited out.
    assert elapsed < UNBOUNDED_STALL_SECONDS / 2


# @scenario "A slot comes back before the caller queued behind it gives up"
def test_the_deadline_is_shorter_than_the_queue_a_caller_waits_in():
    """A slot has to come back before the queue behind it times out.

    If a batch could hold its slot for longer than a waiter is willing to
    queue, the waiters ahead of the freed capacity would 503 anyway and the
    deadline would buy nothing.
    """
    assert server.EVALUATION_TIMEOUT_SECONDS <= server.EVALUATION_QUEUE_TIMEOUT_SECONDS


# @scenario "A stalled model call is answered as a provider timeout"
def test_a_stalled_model_call_is_answered_as_a_provider_timeout(monkeypatch):
    """A provider timeout names the provider; an abandoned batch names nothing.

    Both bounds return the slot, so this is about which error the caller
    reads. Only the model call losing the race makes the answer useful.

    Driven through the batch rather than the endpoint, with one attempt: the
    waits between retries are real seconds, and how many attempts fit is what
    the next test measures instead.
    """
    import litellm
    from langevals_langevals.exact_match import (
        ExactMatchEntry,
        ExactMatchEvaluator,
    )

    def stalled_call(self, entry):
        raise litellm.Timeout(
            message=(
                f"Connection timed out after {server.MODEL_TIMEOUT_SECONDS} seconds."
            ),
            model="gpt-5-mini",
            llm_provider="openai",
        )

    monkeypatch.setattr(ExactMatchEvaluator, "evaluate", stalled_call)

    [result] = ExactMatchEvaluator().evaluate_batch(
        [ExactMatchEntry(output="42", expected_output="42")],
        retries=1,
        # Well above anything this test spends, so the batch deadline cannot
        # be what produces the answer below.
        max_seconds=30,
    )

    assert result.status == "error"
    # Named after the model call, not after the batch giving up. The two are
    # different answers and this is the one that says where to look.
    assert result.error_type == "Timeout"
    assert result.error_type != "EvaluationTimeout"
    assert "litellm.Timeout" in result.details


# @scenario "A stalled model call runs out of attempts before the batch gives up"
@pytest.mark.parametrize(
    "deadline", [0.1, 0.5, 0.99, 1, 1.5, 5, 10, 21, 30, 60, 120, 300, 600, 5000]
)
@pytest.mark.parametrize("override", [None, 0.25, 1.0, 5.0, 90.0, 180.0, 600.0])
def test_every_model_call_attempt_fits_inside_the_batch_deadline(deadline, override):
    """One call under the deadline is not enough: the retries have to fit too.

    An entry dials a stalled provider once per attempt with waits in between.
    If that whole budget runs past the batch deadline, the batch is what gives
    up and the caller reads an abandoned evaluation after all.

    Swept over the deadline and the `LANGEVALS_MODEL_TIMEOUT` override rather
    than read off the live module, so the invariant is the function's and not
    an accident of the default configuration. Both knobs take fractions, so
    the sweep carries deadlines under a second: those have no whole second to
    round the model timeout to, and rounding up to one overran the deadline.
    """
    attempts, timeout = server.resolve_model_call_bounds(
        batch_deadline=float(deadline), model_timeout=override
    )

    assert attempts >= 1
    assert timeout > 0
    assert (
        server.model_call_budget_seconds(attempts=attempts, model_timeout=timeout)
        <= deadline
    )


# @scenario "A slow judge call gets a minute before the deadline is split into retries"
@pytest.mark.parametrize("deadline", [66, 110, 120, 150, 180, 300, 600])
def test_a_derived_model_timeout_never_cuts_a_working_call_short(deadline):
    """Fewer attempts, not shorter ones, when the deadline cannot fit both.

    The hosted evaluators run with a 110 second deadline, which three attempts
    used to split into 30 seconds each: shorter than a judge reading a large
    trace needs, so every attempt timed out the same way.
    """
    attempts, timeout = server.resolve_model_call_bounds(
        batch_deadline=float(deadline)
    )

    assert timeout >= server.MODEL_TIMEOUT_FLOOR_SECONDS
    # Strictly under: a budget that ties the deadline is reported as the batch.
    assert (
        server.model_call_budget_seconds(attempts=attempts, model_timeout=timeout)
        < deadline
    )


def test_the_hosted_deadline_spends_itself_on_one_call():
    assert server.resolve_model_call_bounds(batch_deadline=110.0) == (1, 105.0)


def test_the_default_deadline_keeps_its_three_attempts():
    assert server.resolve_model_call_bounds(batch_deadline=300.0) == (3, 91.0)


# @scenario "A configured model timeout keeps its value whatever the batch allows"
@pytest.mark.parametrize("deadline", [601, 5000])
def test_an_operator_override_keeps_its_value_whatever_the_deadline(deadline):
    """The same LANGEVALS_MODEL_TIMEOUT means the same thing at every deadline.

    The ceiling bounds the timeout this function derives, never the one an
    operator asked for. The override used to survive a wide deadline and be
    cut to the ceiling by a narrow one, so the same configuration produced two
    different per-call timeouts and neither the docstring nor the environment
    said which one was in force.
    """
    attempts, timeout = server.resolve_model_call_bounds(
        batch_deadline=float(deadline), model_timeout=600.0
    )

    assert timeout == 600.0
    assert timeout > server.MODEL_TIMEOUT_CEILING_SECONDS
    assert (
        server.model_call_budget_seconds(attempts=attempts, model_timeout=timeout)
        <= deadline
    )


def test_the_resolved_model_timeout_is_the_one_litellm_applies():
    """A bound that is computed and not applied stops nothing."""
    import litellm

    assert litellm.request_timeout == server.MODEL_TIMEOUT_SECONDS
    assert (
        server.model_call_budget_seconds(
            attempts=server.MODEL_CALL_ATTEMPTS,
            model_timeout=server.MODEL_TIMEOUT_SECONDS,
        )
        <= server.EVALUATION_TIMEOUT_SECONDS
    )


class _ProviderFake:
    """A local HTTP stand-in for the model provider, answering from a script.

    Each request takes the next scripted answer: a status code, `"ok"` for a
    judge verdict, or `"stall"` to hold the socket open past the model timeout.
    """

    def __init__(self, script: list):
        self.script = list(script)
        self.requests = 0
        self.release = threading.Event()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers.get("content-length", 0)))
                fake.requests += 1
                step = fake.script.pop(0) if fake.script else "ok"
                if step == "stall":
                    fake.release.wait(timeout=10)
                    return
                body = fake.body_for(step)
                self.send_response(200 if step == "ok" else step)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    @staticmethod
    def body_for(step) -> bytes:
        if step != "ok":
            return json.dumps(
                {"error": {"message": f"scripted {step}", "type": "scripted"}}
            ).encode()
        verdict = {"reasoning": "fine", "result": True}
        return json.dumps(
            {
                "id": "chatcmpl-1",
                "object": "chat.completion",
                "created": 0,
                "model": "gpt-5-mini",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "tool_calls",
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "call_1",
                                    "type": "function",
                                    "function": {
                                        "name": "evaluation",
                                        "arguments": json.dumps(verdict),
                                    },
                                }
                            ],
                        },
                    }
                ],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            }
        ).encode()

    def close(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def provider(monkeypatch):
    """Points the real judge's litellm call at a scripted local provider."""
    import litellm
    from langevals_core import base_evaluator
    from langevals_core import litellm_patch

    litellm_patch.patch_litellm()
    monkeypatch.setattr(base_evaluator, "RETRY_MIN_WAIT_SECONDS", 0)
    monkeypatch.setattr(base_evaluator, "RETRY_MAX_WAIT_SECONDS", 0)
    monkeypatch.setattr(litellm, "request_timeout", 1)
    # The OpenAI client retries a 429 on its own; the count under test is the evaluator's.
    sent = litellm_patch.originals["completion"]
    monkeypatch.setitem(
        litellm_patch.originals,
        "completion",
        lambda *args, **kwargs: sent(*args, **{**kwargs, "max_retries": 0}),
    )
    fakes: list[_ProviderFake] = []

    def start(script: list) -> _ProviderFake:
        fake = _ProviderFake(script)
        fakes.append(fake)
        monkeypatch.setenv("OPENAI_BASE_URL", fake.url)
        monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
        return fake

    yield start
    for fake in fakes:
        fake.close()


def _one_attempt_judge_batch():
    """A real boolean judge, one attempt bought, its model call going to the provider."""
    from langevals_langevals.llm_boolean import (
        CustomLLMBooleanEntry,
        CustomLLMBooleanEvaluator,
        CustomLLMBooleanSettings,
    )

    judge = CustomLLMBooleanEvaluator(
        settings=CustomLLMBooleanSettings(model="openai/gpt-5-mini", prompt="Is it polite?")
    )
    [result] = judge.evaluate_batch(
        [CustomLLMBooleanEntry(input="hi", output="hello")],
        retries=1,
        max_seconds=30,
    )
    return result


# @scenario "A fast provider failure gets one more try when the deadline bought only one"
def test_a_fast_rate_limit_gets_one_retry_when_the_budget_bought_one_attempt(provider):
    fake = provider([429, "ok"])

    result = _one_attempt_judge_batch()

    assert result.status == "processed"
    assert fake.requests == 2


# @scenario "A fast provider failure gets one more try when the deadline bought only one"
def test_a_timeout_is_never_retried_past_the_attempts_the_budget_bought(provider):
    fake = provider(["stall", "ok"])

    result = _one_attempt_judge_batch()

    assert result.error_type == "Timeout"
    assert fake.requests == 1


# @scenario "A fast provider failure gets one more try when the deadline bought only one"
def test_a_second_fast_failure_is_not_retried_again(provider):
    fake = provider([429, 429, "ok"])

    result = _one_attempt_judge_batch()

    assert result.error_type == "RateLimitError"
    assert fake.requests == 2


# @scenario "A fast provider failure gets one more try when the deadline bought only one"
def test_a_slow_failure_is_not_retried_past_the_attempts_the_budget_bought(
    provider, monkeypatch
):
    from langevals_core import base_evaluator

    monkeypatch.setattr(base_evaluator, "FAST_FAILURE_SECONDS", -1)
    fake = provider([429, "ok"])

    result = _one_attempt_judge_batch()

    assert result.error_type == "RateLimitError"
    assert fake.requests == 1


# @scenario "A fast provider failure gets one more try when the deadline bought only one"
@pytest.mark.parametrize("status", [401, 404])
def test_a_failed_authentication_or_missing_model_is_not_retried(provider, status):
    fake = provider([status, "ok"])

    result = _one_attempt_judge_batch()

    assert result.status == "error"
    assert fake.requests == 1
