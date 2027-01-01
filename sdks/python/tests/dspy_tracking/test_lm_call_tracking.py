"""A tracked LM still works under a real `dspy.Predict`, and its calls are recorded."""

import uuid

import dspy
import pytest

from langwatch.dspy import DSPyTracer, LangWatchDSPy


@pytest.fixture
def tracker(monkeypatch):
    monkeypatch.setenv("LITELLM_LOCAL_MODEL_COST_MAP", "True")
    # Start from dspy's own call: another test may have left its patch in place.
    monkeypatch.setattr(dspy.LM, "__call__", dspy.BaseLM.__call__)
    monkeypatch.delattr(dspy.LM, "_original_call", raising=False)
    tracker = LangWatchDSPy.__new__(LangWatchDSPy)
    tracker.llm_calls_buffer = []
    tracker.patch_llms()
    yield tracker
    del dspy.LM._original_call


@pytest.fixture
def traced_lm_span(monkeypatch):
    """The tracer's wrapper around `dspy.LM`, and what it writes on its span."""
    recorded: dict = {}

    class Span:
        def update(self, **kwargs):
            recorded.update(kwargs)

    tracer = DSPyTracer.__new__(DSPyTracer)
    monkeypatch.setattr(tracer, "safe_get_current_span", lambda: Span())
    monkeypatch.setattr(
        dspy.LM, "__original_call__", dspy.BaseLM.__call__, raising=False
    )
    monkeypatch.setattr(dspy.LM, "__call__", tracer.patched_language_model_call())
    return recorded


def ask(question: str) -> str:
    lm = dspy.LM(
        "openai/gpt-4o-mini",
        api_key="sk-test",
        mock_response="[[ ## answer ## ]]\nrock\n\n[[ ## completed ## ]]",
    )
    with dspy.context(lm=lm, adapter=dspy.ChatAdapter()):
        return dspy.Predict("question -> answer")(question=question).answer


def test_records_the_call_a_predict_makes(tracker):
    assert ask(f"which genre? {uuid.uuid4()}") == "rock"

    [call] = tracker.llm_calls_buffer
    assert "rock" in str(call["response"]["output"])
    assert call["prompt_tokens"] > 0
    assert call["cost"] > 0
    assert "cached" not in call["response"]


def test_traces_the_messages_and_the_answer_of_a_predict(traced_lm_span):
    assert ask(f"which genre? {uuid.uuid4()}") == "rock"

    assert [message["role"] for message in traced_lm_span["input"]] == [
        "system",
        "user",
    ]
    [answer] = traced_lm_span["output"]
    assert "rock" in answer["content"]
    assert traced_lm_span["metrics"]["prompt_tokens"] > 0


def test_a_cache_hit_is_marked_and_not_charged_again(tracker):
    question = f"which genre? {uuid.uuid4()}"
    ask(question)
    ask(question)

    first, second = tracker.llm_calls_buffer
    assert first["cost"] > 0
    assert second["response"]["cached"] is True
    assert not second["cost"]
