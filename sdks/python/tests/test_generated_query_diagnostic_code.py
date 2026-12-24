"""
A query answer's diagnostic `code` reads a code a later server release adds as a plain
string, instead of raising on the whole answer and losing its rows.

The generator makes a closed Enum of every enum, so scripts/spec-for-python-generator.py
opens the diagnostic `code` of POST /api/v1/query to the Enum or a string.
"""

import pytest

from langwatch.generated.langwatch_rest_api_client.models.post_api_v1_query_response_200_diagnostics_item import (
    PostApiV1QueryResponse200DiagnosticsItem,
)
from langwatch.generated.langwatch_rest_api_client.models.post_api_v1_query_response_400 import (
    PostApiV1QueryResponse400,
)
from langwatch.generated.langwatch_rest_api_client.models.post_api_v1_query_response_200_diagnostics_item_code import (
    PostApiV1QueryResponse200DiagnosticsItemCode,
)

pytestmark = pytest.mark.unit


class TestQueryDiagnosticCode:
    def test_reads_a_known_code_as_the_enum(self) -> None:
        parsed = PostApiV1QueryResponse200DiagnosticsItem.from_dict(
            {"code": "SLOW_QUERY", "message": "Slow query: the database spent 12.4 s on it."}
        )
        assert parsed.code is PostApiV1QueryResponse200DiagnosticsItemCode.SLOW_QUERY

    def test_reads_a_code_a_later_release_adds_as_a_string(self) -> None:
        parsed = PostApiV1QueryResponse200DiagnosticsItem.from_dict(
            {"code": "A_LATER_RELEASE_CODE", "message": "Something new."}
        )
        assert parsed.code == "A_LATER_RELEASE_CODE"
        assert parsed.message == "Something new."
        assert parsed.to_dict()["code"] == "A_LATER_RELEASE_CODE"

    def test_reads_unbounded_time_range_as_the_enum(self) -> None:
        parsed = PostApiV1QueryResponse200DiagnosticsItem.from_dict(
            {
                "code": "UNBOUNDED_TIME_RANGE",
                "message": "traces was read with no condition on OccurredAt.",
                "meta": {"view": "traces", "timeColumn": "OccurredAt"},
            }
        )
        assert parsed.code is PostApiV1QueryResponse200DiagnosticsItemCode.UNBOUNDED_TIME_RANGE


class TestQueryRefusalViolations:
    """
    A refusal's violations ride in its open `meta`: the SDK names the refusal's code and keeps
    each violation's code as the server sent it, with no enum of violation codes.
    """

    def test_keeps_a_time_range_required_violation_in_meta(self) -> None:
        violation = {
            "code": "TIME_RANGE_REQUIRED",
            "clause": "filter",
            "message": "traces reads its whole history unless the SELECT that reads it bounds OccurredAt below.",
            "hint": "Add a lower bound on traces.OccurredAt: WHERE OccurredAt >= now() - INTERVAL 7 DAY.",
            "view": "traces",
            "timeColumn": "OccurredAt",
        }
        parsed = PostApiV1QueryResponse400.from_dict(
            {
                "type": "bad_request",
                "code": "lwql_not_permitted",
                "message": "The submitted SQL is not permitted by the LangWatchQL analytics policy.",
                "retryable": False,
                "meta": {"violations": [violation]},
            }
        )
        assert parsed.code == "lwql_not_permitted"
        assert parsed.meta["violations"] == [violation]
