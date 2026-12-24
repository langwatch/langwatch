"""An evaluator whose provider key is missing answers an error naming it, never a 500.

Scenarios: specs/evaluators/evaluator-missing-provider-env.feature
"""

import os
import sys

# Same import guard as the other files in this directory.
_original_argv = sys.argv
_original_preload = os.environ.get("DISABLE_EVALUATORS_PRELOAD")
sys.argv = ["server.py", "--only", "openai"]
os.environ["DISABLE_EVALUATORS_PRELOAD"] = "1"
try:
    from langevals import server  # noqa: F401
finally:
    sys.argv = _original_argv
    if _original_preload is None:
        os.environ.pop("DISABLE_EVALUATORS_PRELOAD", None)
    else:
        os.environ["DISABLE_EVALUATORS_PRELOAD"] = _original_preload

from fastapi.testclient import TestClient

from langevals_core.base_evaluator import EnvMissingException, never_retried
from langevals_openai import moderation

MODERATION_ROUTE = "/openai/moderation/evaluate"

# Another test file may have imported the server first with other evaluators only.
if not any(getattr(route, "path", None) == MODERATION_ROUTE for route in server.app.routes):
    server.create_evaluator_routes(moderation.OpenAIModerationEvaluator)


# @scenario "A run without the provider key answers an error naming the key and the provider"
def test_a_run_without_the_key_answers_an_error_naming_it(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    response = TestClient(server.app).post(
        MODERATION_ROUTE,
        json={"data": [{"input": "hello"}, {"input": "there"}]},
    )

    assert response.status_code == 200
    results = response.json()
    assert len(results) == 2
    for result in results:
        assert result["status"] == "error"
        assert result["error_type"] == "EnvMissingException"
        assert "OPENAI_API_KEY" in result["details"]
        assert "call OpenAI" in result["details"]
        assert "environment LangWatch runs in" in result["details"]


# @scenario "A missing provider key is not retried"
def test_a_missing_key_is_never_retried():
    assert never_retried(EnvMissingException("OPENAI_API_KEY is not set"))


# @scenario "A run with the provider key in the request is not refused"
def test_a_key_sent_with_the_request_is_used(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    sent_keys = []

    def stopped_before_the_network(client, contents, deadline):
        sent_keys.append(client.api_key)
        raise moderation._DeadlinePassed()

    monkeypatch.setattr(moderation, "_moderate", stopped_before_the_network)

    response = TestClient(server.app).post(
        MODERATION_ROUTE,
        json={
            "data": [{"input": "hello"}],
            "env": {"OPENAI_API_KEY": "sk-from-request"},
        },
    )

    assert response.status_code == 200
    assert response.json()[0]["error_type"] != "EnvMissingException"
    assert sent_keys == ["sk-from-request"]
