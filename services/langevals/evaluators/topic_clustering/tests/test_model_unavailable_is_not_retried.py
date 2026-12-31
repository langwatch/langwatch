"""A model the provider refuses is answered on the first call: every retry would be refused too.

Spec: specs/nlp-go/topic-clustering.feature
"""

import httpx
import litellm
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import langevals_topic_clustering.batch_clustering as batch_clustering
from langevals_topic_clustering.refusals import is_model_unavailable
from langevals_topic_clustering.topic_naming import (
    generate_topic_names_split_and_improve_similar_names,
)
from langevals_topic_clustering.utils import generate_embeddings

PROVIDER = {"llm_provider": "openai", "model": "gpt-5-mini"}


def refusing_provider(monkeypatch, call):
    """The provider answering every `call` with a 404 for the model; returns the calls it got."""
    calls = []

    def refuse(*_args, **kwargs):
        calls.append(kwargs)
        raise litellm.exceptions.NotFoundError(
            message="The model gpt-5-mini has been deprecated", **PROVIDER
        )

    monkeypatch.setattr(litellm, call, refuse)
    return calls


def forbidden(message):
    return litellm.exceptions.PermissionDeniedError(
        message=message,
        response=httpx.Response(403, request=httpx.Request("POST", "https://provider.example")),
        **PROVIDER,
    )


@pytest.fixture
def client():
    app = FastAPI()
    batch_clustering.setup_endpoints(app)
    return TestClient(app)


def request_body(trace_count):
    return {
        "project_id": "project_1",
        "traces": [
            {"trace_id": f"trace_{i}", "input": f"hello {i}", "topic_id": None, "subtopic_id": None}
            for i in range(trace_count)
        ],
        "litellm_params": {"model": "openai/gpt-5-mini"},
        "embeddings_litellm_params": {"model": "openai/text-embedding-3-small"},
    }


# @scenario "A model the provider refuses is called once"
def test_a_refused_naming_model_is_called_once(client, monkeypatch):
    calls = refusing_provider(monkeypatch, "completion")
    trace = {"trace_id": "trace_1", "input": "hello", "embeddings": [0.0, 1.0]}
    monkeypatch.setattr(batch_clustering, "fill_embeddings", lambda *_args: [trace])
    monkeypatch.setattr(
        batch_clustering,
        "build_hierarchy",
        lambda *_args: {"Topic 1": {"Subtopic 1": [trace], "Subtopic 2": [trace]}},
    )

    response = client.post("/topics/batch_clustering", json=request_body(1))

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "model_provider_model_unavailable"
    # Topics and subtopics are named side by side, so each asks for its own names once.
    asked = [str(call["messages"]) for call in calls]
    assert len(asked) == len(set(asked)) > 0


# @scenario "A model the provider refuses is called once"
def test_a_refused_naming_model_stops_the_batches_after_it(monkeypatch):
    calls = refusing_provider(monkeypatch, "completion")

    with pytest.raises(ValueError):
        generate_topic_names_split_and_improve_similar_names(
            {"model": "openai/gpt-5-mini"},
            {"model": "openai/text-embedding-3-small"},
            [["example"] * 400] * 3,
        )

    assert len(calls) == 1


# @scenario "A model the provider refuses is called once"
def test_a_refused_embeddings_model_is_called_once(client, monkeypatch):
    calls = refusing_provider(monkeypatch, "embedding")

    response = client.post("/topics/batch_clustering", json=request_body(3))

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "model_provider_model_unavailable"
    assert len(calls) == 1


# @scenario "A model the provider refuses is called once"
def test_a_refused_embeddings_batch_is_not_sent_again_one_text_at_a_time(monkeypatch):
    calls = refusing_provider(monkeypatch, "embedding")

    with pytest.raises(litellm.exceptions.NotFoundError):
        generate_embeddings(["a", "b", "c"], {"model": "openai/text-embedding-3-small"})

    assert len(calls) == 1


# @scenario "A wrong provider address reads like a model that is gone"
def test_a_404_for_the_address_is_answered_like_one_for_the_model(client, monkeypatch):
    calls = []

    def wrong_address(*_args, **kwargs):
        calls.append(kwargs)
        raise litellm.exceptions.NotFoundError(message="404 page not found", **PROVIDER)

    monkeypatch.setattr(litellm, "embedding", wrong_address)

    response = client.post("/topics/batch_clustering", json=request_body(3))

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "model_provider_model_unavailable"
    assert len(calls) == 1


# @scenario "A model the key has no access to is recognised in each provider's words"
@pytest.mark.parametrize(
    "message",
    [
        "Project proj_1 does not have access to model gpt-5-mini",
        "Your organization does not have access to this model",
        "You don't have access to the model with the specified model ID.",
        "User: arn:aws:iam::000000000000:user/acme is not authorized to perform:"
        " bedrock:InvokeModel on resource: arn:aws:bedrock:eu-central-1::foundation-model/acme",
        "Permission 'aiplatform.endpoints.predict' denied on resource"
        " '//aiplatform.googleapis.com/projects/acme/locations/europe-west4/publishers/google'",
    ],
)
def test_a_403_about_the_model_is_a_model_unavailable(message):
    assert is_model_unavailable(forbidden(message))


# @scenario "A model the key has no access to is recognised in each provider's words"
def test_a_403_about_anything_else_is_not():
    assert not is_model_unavailable(forbidden("Your account is disabled, contact support"))
