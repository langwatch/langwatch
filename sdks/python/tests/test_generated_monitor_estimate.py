"""
The estimate of an online evaluation reads from a server that does not send
matchedUnit yet, instead of raising on the whole answer.
"""

from typing import Any

import pytest

from langwatch.generated.langwatch_rest_api_client.models.post_api_monitors_estimate_response_200_type_0 import (
    PostApiMonitorsEstimateResponse200Type0,
)

pytestmark = pytest.mark.unit

ESTIMATE: dict[str, Any] = {
    "valid": True,
    "window": {
        "days": 7,
        "start": "2026-12-06T00:00:00Z",
        "end": "2026-12-13T00:00:00Z",
    },
    "traces": {"perDay": 700, "isAtLeast": False},
    "matched": {"perDay": 200, "isAtLeast": False},
    "calls": {"perDay": 100, "isAtLeast": False},
    "costPerCallUsd": 0.001,
    "costPerDayUsd": 0.1,
    "pricing": {"basis": "model_rate", "tokensPerCall": 900, "sizedFrom": "sample"},
    "countedAt": "2026-12-13T00:00:00Z",
    "isCached": False,
}


def test_reads_an_estimate_without_the_unit_counted() -> None:
    parsed = PostApiMonitorsEstimateResponse200Type0.from_dict(ESTIMATE)
    assert parsed.matched.per_day == 200
    assert "matchedUnit" not in parsed.to_dict()


def test_reads_the_unit_counted() -> None:
    answer = {**ESTIMATE, "matchedUnit": "conversation"}
    parsed = PostApiMonitorsEstimateResponse200Type0.from_dict(answer)
    assert parsed.to_dict() == answer
