"""
An evaluator call to Vertex AI takes the Google Cloud service account key the
provider documents; any other credential is refused by name before the call.

The stub stands in for the provider, so every assertion is about what leaves
langevals. No API keys and no network.

Spec: specs/evaluators/langevals-vertex-service-account-key.feature
"""

import json
import os

import pytest

from langevals_core import litellm_patch
from langevals_core.litellm_patch import (
    VertexServiceAccountKeyRequiredError,
    patch_litellm,
)
from langevals_core.request_env import request_env

MODEL = "vertex_ai/gemini-2.5-flash"
EMBEDDINGS_MODEL = "vertex_ai/text-embedding-005"

SERVICE_ACCOUNT_KEY = {
    "type": "service_account",
    "project_id": "acme-ai",
    "private_key_id": "0123456789abcdef",
    "private_key": "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n",
    "client_email": "judge@acme-ai.iam.gserviceaccount.com",
    "client_id": "100000000000000000000",
    "token_uri": "https://oauth2.googleapis.com/token",
}


def key_json(**fields) -> str:
    return json.dumps({**SERVICE_ACCOUNT_KEY, **fields})


def key_json_without(field: str) -> str:
    return json.dumps({k: v for k, v in SERVICE_ACCOUNT_KEY.items() if k != field})


NOT_A_SERVICE_ACCOUNT_KEY = {
    "authorized user": key_json(type="authorized_user"),
    "external account": key_json(type="external_account"),
    "impersonated service account": key_json(type="impersonated_service_account"),
    "no type": key_json_without("type"),
    "other token endpoint": key_json(token_uri="https://tokens.example.com/token"),
    "token endpoint that is not a string": key_json(token_uri=["https://oauth2.googleapis.com/token"]),
    "empty token endpoint": key_json(token_uri=""),
    "null token endpoint": key_json(token_uri=None),
    "OAuth installed client file": key_json(installed={"client_id": "1"}),
    "OAuth web client file": key_json(web={"client_id": "1"}),
    "not JSON": "not json",
    "a JSON list": json.dumps([SERVICE_ACCOUNT_KEY]),
    "token endpoint named twice, the last not Google's": (
        '{"type": "service_account", "token_uri": "https://oauth2.googleapis.com/token",'
        ' "token_uri": "https://tokens.example.com/token"}'
    ),
    "token endpoint named twice, the last null": (
        '{"type": "service_account", "token_uri": "https://oauth2.googleapis.com/token",'
        ' "token_uri": null}'
    ),
}

SERVICE_ACCOUNT_KEYS = {
    "current Google token endpoint": key_json(),
    "legacy Google token endpoint": key_json(token_uri="https://accounts.google.com/o/oauth2/token"),
    "no token endpoint": key_json_without("token_uri"),
    "type named twice, the last a service account": (
        '{"type": "authorized_user", "type": "service_account",'
        ' "token_uri": "https://oauth2.googleapis.com/token"}'
    ),
}


class _Provider:
    def __init__(self):
        self.requests: list[dict] = []

    def __call__(self, *args, **kwargs):
        self.requests.append(kwargs)
        return "verdict response"

    async def acall(self, *args, **kwargs):
        return self(*args, **kwargs)


@pytest.fixture
def provider(monkeypatch):
    """The real patched path over a stub provider, with no ambient Google
    credential or X_LITELLM_ settings on the server."""
    for key in list(os.environ):
        if key.startswith("X_LITELLM_"):
            monkeypatch.delenv(key)
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)

    patch_litellm()
    stub = _Provider()
    monkeypatch.setitem(litellm_patch.originals, "completion", stub)
    monkeypatch.setitem(litellm_patch.originals, "acompletion", stub.acall)
    monkeypatch.setitem(litellm_patch.originals, "embedding", stub)
    return stub


def judge(**overrides):
    return litellm_patch.litellm.completion(
        model=MODEL, messages=[{"role": "user", "content": "Is the user frustrated?"}], **overrides
    )


# @scenario "A Vertex credential that is not a service account key is refused before the call"
@pytest.mark.parametrize("credentials", NOT_A_SERVICE_ACCOUNT_KEY.values(), ids=NOT_A_SERVICE_ACCOUNT_KEY.keys())
def test_a_request_credential_that_is_not_a_service_account_key_is_refused(provider, credentials):
    with request_env({"GOOGLE_APPLICATION_CREDENTIALS": credentials}):
        with pytest.raises(VertexServiceAccountKeyRequiredError, match="service account key"):
            judge()

    assert provider.requests == []


# @scenario "A Vertex credential that is not a service account key is refused before the call"
def test_a_credential_named_as_a_call_argument_is_refused(provider):
    with pytest.raises(VertexServiceAccountKeyRequiredError):
        judge(vertex_credentials=key_json(type="authorized_user"))
    with pytest.raises(VertexServiceAccountKeyRequiredError):
        judge(vertex_credentials={**SERVICE_ACCOUNT_KEY, "type": "authorized_user"})

    assert provider.requests == []


# @scenario "A Vertex credential that is not a service account key is refused before the call"
@pytest.mark.parametrize("argument", ["vertex_credentials", "vertex_ai_credentials"])
def test_a_credential_under_either_litellm_name_is_refused(provider, argument):
    with pytest.raises(VertexServiceAccountKeyRequiredError):
        judge(**{argument: key_json(type="authorized_user")})
    with request_env({f"X_LITELLM_{argument}": key_json(type="authorized_user")}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            judge()
    with request_env({f"X_LITELLM_EMBEDDINGS_{argument}": key_json(type="authorized_user")}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            litellm_patch.litellm.embedding(model=EMBEDDINGS_MODEL, input=["hello"])

    assert provider.requests == []


# @scenario "A Vertex credential that is not a service account key is refused before the call"
@pytest.mark.anyio
async def test_an_async_call_is_refused_too(provider):
    with request_env({"GOOGLE_APPLICATION_CREDENTIALS": key_json(type="authorized_user")}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            await litellm_patch.litellm.acompletion(model=MODEL, messages=[{"role": "user", "content": "hi"}])

    assert provider.requests == []


# @scenario "A Vertex credential that is not a service account key is refused before the call"
def test_an_embeddings_call_is_refused_too(provider):
    with request_env({"GOOGLE_APPLICATION_CREDENTIALS": key_json(type="authorized_user")}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            litellm_patch.litellm.embedding(model=EMBEDDINGS_MODEL, input=["hello"])

    assert provider.requests == []


SERVER_CREDENTIAL_FILE = "/var/secrets/google/key.json"
AUTHORIZED_USER = json.dumps(
    {
        "type": "authorized_user",
        "client_id": "gcloud-client.apps.googleusercontent.com",
        "client_secret": "gcloud-client-secret",
        "refresh_token": "1//refresh-token",
    }
)


def embed(**overrides):
    return litellm_patch.litellm.embedding(model=EMBEDDINGS_MODEL, input=["hello"], **overrides)


# @scenario "The deployment's own Google credentials are not checked"
@pytest.mark.parametrize(
    "server_credentials", [SERVER_CREDENTIAL_FILE, AUTHORIZED_USER], ids=["file path", "authorized user"]
)
def test_the_server_google_credentials_go_out_unchecked(provider, monkeypatch, server_credentials):
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", server_credentials)

    with request_env({}):
        judge()

    assert provider.requests[-1]["vertex_credentials"] == server_credentials


# @scenario "The deployment's own Google credentials are not checked"
@pytest.mark.parametrize("argument", ["vertex_credentials", "vertex_ai_credentials"])
@pytest.mark.parametrize(
    "server_credentials", [SERVER_CREDENTIAL_FILE, AUTHORIZED_USER], ids=["file path", "authorized user"]
)
def test_the_server_litellm_settings_go_out_unchecked(provider, monkeypatch, argument, server_credentials):
    monkeypatch.setenv(f"X_LITELLM_{argument}", server_credentials)
    monkeypatch.setenv(f"X_LITELLM_EMBEDDINGS_{argument}", server_credentials)

    with request_env({}):
        judge()
        embed()

    assert [request[argument] for request in provider.requests] == [server_credentials] * 2


# @scenario "A request credential is checked even when the deployment has its own"
@pytest.mark.parametrize("argument", ["vertex_credentials", "vertex_ai_credentials"])
def test_a_request_credential_is_refused_over_a_good_server_one(provider, monkeypatch, argument):
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", key_json())
    monkeypatch.setenv(f"X_LITELLM_{argument}", key_json())
    monkeypatch.setenv(f"X_LITELLM_EMBEDDINGS_{argument}", key_json())

    with request_env({"GOOGLE_APPLICATION_CREDENTIALS": AUTHORIZED_USER}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            judge()
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            embed()
    with request_env({f"X_LITELLM_{argument}": AUTHORIZED_USER}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            judge()
    with request_env({f"X_LITELLM_EMBEDDINGS_{argument}": AUTHORIZED_USER}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            embed()
    with request_env({}):
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            judge(**{argument: AUTHORIZED_USER})
        with pytest.raises(VertexServiceAccountKeyRequiredError):
            embed(**{argument: AUTHORIZED_USER})

    assert provider.requests == []


# @scenario "A service account key reaches the provider"
@pytest.mark.parametrize("credentials", SERVICE_ACCOUNT_KEYS.values(), ids=SERVICE_ACCOUNT_KEYS.keys())
def test_a_service_account_key_reaches_the_provider_unchanged(provider, credentials):
    with request_env({"GOOGLE_APPLICATION_CREDENTIALS": credentials}):
        judge()

    assert provider.requests[-1]["vertex_credentials"] == credentials


# @scenario "A service account key reaches the provider"
def test_a_server_service_account_key_and_a_key_as_a_dict_reach_the_provider(provider, monkeypatch):
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", key_json())

    with request_env({}):
        judge()
        judge(vertex_credentials=SERVICE_ACCOUNT_KEY)

    assert [request["vertex_credentials"] for request in provider.requests] == [
        key_json(),
        SERVICE_ACCOUNT_KEY,
    ]


# @scenario "A service account key reaches the provider"
def test_a_call_with_no_credential_is_left_to_the_deployment(provider):
    with request_env({}):
        judge()

    assert "vertex_credentials" not in provider.requests[-1]
