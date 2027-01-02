from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_by_monitor_id_results_latest_response_200_results_item_status import (
    GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItemStatus,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem:
    """
    Attributes:
        evaluation_id (str):
        trace_id (str):
        trace_name (None | str):
        duration_ms (float | None):
        conversation_id (None | str):
        occurred_at (int):
        status (GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItemStatus):
        passed (bool | None):
        score (float | None):
        label (None | str):
        details (None | str):
        skip_code (str | Unset):
        failure_cause (str | Unset):
    """

    evaluation_id: str
    trace_id: str
    trace_name: None | str
    duration_ms: float | None
    conversation_id: None | str
    occurred_at: int
    status: GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItemStatus
    passed: bool | None
    score: float | None
    label: None | str
    details: None | str
    skip_code: str | Unset = UNSET
    failure_cause: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        evaluation_id = self.evaluation_id

        trace_id = self.trace_id

        trace_name: None | str
        trace_name = self.trace_name

        duration_ms: float | None
        duration_ms = self.duration_ms

        conversation_id: None | str
        conversation_id = self.conversation_id

        occurred_at = self.occurred_at

        status = self.status.value

        passed: bool | None
        passed = self.passed

        score: float | None
        score = self.score

        label: None | str
        label = self.label

        details: None | str
        details = self.details

        skip_code = self.skip_code

        failure_cause = self.failure_cause

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "evaluationId": evaluation_id,
                "traceId": trace_id,
                "traceName": trace_name,
                "durationMs": duration_ms,
                "conversationId": conversation_id,
                "occurredAt": occurred_at,
                "status": status,
                "passed": passed,
                "score": score,
                "label": label,
                "details": details,
            }
        )
        if skip_code is not UNSET:
            field_dict["skipCode"] = skip_code
        if failure_cause is not UNSET:
            field_dict["failureCause"] = failure_cause

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        evaluation_id = d.pop("evaluationId")

        trace_id = d.pop("traceId")

        def _parse_trace_name(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        trace_name = _parse_trace_name(d.pop("traceName"))

        def _parse_duration_ms(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        duration_ms = _parse_duration_ms(d.pop("durationMs"))

        def _parse_conversation_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        conversation_id = _parse_conversation_id(d.pop("conversationId"))

        occurred_at = d.pop("occurredAt")

        status = GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItemStatus(d.pop("status"))

        def _parse_passed(data: object) -> bool | None:
            if data is None:
                return data
            return cast(bool | None, data)

        passed = _parse_passed(d.pop("passed"))

        def _parse_score(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        score = _parse_score(d.pop("score"))

        def _parse_label(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        label = _parse_label(d.pop("label"))

        def _parse_details(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        details = _parse_details(d.pop("details"))

        skip_code = d.pop("skipCode", UNSET)

        failure_cause = d.pop("failureCause", UNSET)

        get_api_monitors_by_monitor_id_results_latest_response_200_results_item = cls(
            evaluation_id=evaluation_id,
            trace_id=trace_id,
            trace_name=trace_name,
            duration_ms=duration_ms,
            conversation_id=conversation_id,
            occurred_at=occurred_at,
            status=status,
            passed=passed,
            score=score,
            label=label,
            details=details,
            skip_code=skip_code,
            failure_cause=failure_cause,
        )

        return get_api_monitors_by_monitor_id_results_latest_response_200_results_item
