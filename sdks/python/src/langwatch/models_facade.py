"""
LangWatch's own models on the AI gateway, with the same API key: the model
list with prices, Decisions and PII. Chat stays on the OpenAI SDK pointed at
the gateway. A charged call is sent once and never retried.

Spec: specs/python-sdk/models-helper.feature
"""

import os
import re
from typing import Any, Dict, List, Optional

import httpx

from langwatch.http_client import create_client
from langwatch.state import DEFAULT_ENDPOINT, get_api_key, get_endpoint, normalize_endpoint
from langwatch.utils.gateway_http import raise_for_status

CLOUD_GATEWAY_URL = "https://gateway.langwatch.ai"
LOCAL_GATEWAY_URL = "http://localhost:5563"
_LOCAL_ENDPOINT = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")


def resolve_gateway_url(endpoint: str, gateway_url: Optional[str] = None) -> Optional[str]:
    """The gateway for an endpoint: the one named, the Cloud gateway for the
    Cloud endpoint, the local one for a localhost endpoint, else None, so a
    key is never sent to a host its owner did not choose."""
    for candidate in (gateway_url, os.environ.get("LANGWATCH_GATEWAY_URL")):
        if candidate and candidate.strip():
            return normalize_endpoint(candidate)
    normalized = normalize_endpoint(endpoint)
    if normalized == DEFAULT_ENDPOINT:
        return CLOUD_GATEWAY_URL
    if _LOCAL_ENDPOINT.match(normalized):
        return LOCAL_GATEWAY_URL
    return None


class _Pii:
    def __init__(self, models: "ModelsFacade") -> None:
        self._models = models

    def detect(self, text: str) -> Dict[str, Any]:
        """Find personal data in a text: each entity with its type and place."""
        return self._models._request("detect PII", "POST", "/v1/pii/detect", {"text": text})

    def redact(self, text: str) -> Dict[str, Any]:
        """The text with personal data replaced by type markers, under ``text``."""
        return self._models._request("redact PII", "POST", "/v1/pii/redact", {"text": text})


class ModelsFacade:
    """LangWatch models through the AI gateway."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        endpoint: Optional[str] = None,
        gateway_url: Optional[str] = None,
        http_client: Optional[httpx.Client] = None,
    ) -> None:
        self._api_key = api_key
        self._endpoint = endpoint
        self._gateway_url = gateway_url
        self._http = http_client or create_client(timeout=60.0)
        self.pii = _Pii(self)

    @classmethod
    def from_global(cls) -> "ModelsFacade":
        """Read the configured key and endpoint (setup() or the environment) at
        each call, so a later setup() still reaches a helper taken earlier."""
        return cls()

    def list(self) -> List[Dict[str, Any]]:
        """The LangWatch models this key may call, each with its ``pricing``."""
        return self._request("list models", "GET", "/v1/models")["data"]

    def decide(self, model: str, state: str, questions: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Ask a LangWatch model typed questions (predicate or choice) about a
        state text, on the Decisions route. ``state`` is sent as ``input``."""
        return self._request(
            f"decide with {model}",
            "POST",
            "/v1/decisions",
            {"model": model, "input": state, "questions": questions},
        )

    def _request(
        self, operation: str, method: str, path: str, body: Optional[Dict[str, Any]] = None
    ) -> Any:
        endpoint = self._endpoint if self._endpoint is not None else get_endpoint()
        api_key = self._api_key if self._api_key is not None else get_api_key()
        gateway = resolve_gateway_url(endpoint, self._gateway_url)
        if gateway is None:
            raise GatewayUrlRequiredError(
                f"{operation}: no AI gateway address for {endpoint}. "
                "Set LANGWATCH_GATEWAY_URL to your gateway's URL."
            )
        response = self._http.request(
            method,
            gateway + path,
            json=body,
            headers={"Authorization": f"Bearer {api_key}"},
        )
        raise_for_status(response, operation=operation)
        return response.json()


class GatewayUrlRequiredError(ValueError):
    """No gateway address for a self-hosted endpoint: set LANGWATCH_GATEWAY_URL."""

    code = "gateway_url_required"
