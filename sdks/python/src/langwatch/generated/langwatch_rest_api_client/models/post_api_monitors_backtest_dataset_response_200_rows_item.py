from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_backtest_dataset_response_200_rows_item_status import (
    PostApiMonitorsBacktestDatasetResponse200RowsItemStatus,
)

if TYPE_CHECKING:
    from ..models.post_api_monitors_backtest_dataset_response_200_rows_item_variables import (
        PostApiMonitorsBacktestDatasetResponse200RowsItemVariables,
    )


T = TypeVar("T", bound="PostApiMonitorsBacktestDatasetResponse200RowsItem")


@_attrs_define
class PostApiMonitorsBacktestDatasetResponse200RowsItem:
    """
    Attributes:
        row_id (str):
        variables (PostApiMonitorsBacktestDatasetResponse200RowsItemVariables):
        status (PostApiMonitorsBacktestDatasetResponse200RowsItemStatus):
        passed (bool | None):
        score (float | None):
        label (None | str):
        details (None | str):
        cost_usd (float | None):
        expected (None | str):
        agrees (bool | None):
    """

    row_id: str
    variables: PostApiMonitorsBacktestDatasetResponse200RowsItemVariables
    status: PostApiMonitorsBacktestDatasetResponse200RowsItemStatus
    passed: bool | None
    score: float | None
    label: None | str
    details: None | str
    cost_usd: float | None
    expected: None | str
    agrees: bool | None

    def to_dict(self) -> dict[str, Any]:
        row_id = self.row_id

        variables = self.variables.to_dict()

        status = self.status.value

        passed: bool | None
        passed = self.passed

        score: float | None
        score = self.score

        label: None | str
        label = self.label

        details: None | str
        details = self.details

        cost_usd: float | None
        cost_usd = self.cost_usd

        expected: None | str
        expected = self.expected

        agrees: bool | None
        agrees = self.agrees

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "rowId": row_id,
                "variables": variables,
                "status": status,
                "passed": passed,
                "score": score,
                "label": label,
                "details": details,
                "costUsd": cost_usd,
                "expected": expected,
                "agrees": agrees,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_backtest_dataset_response_200_rows_item_variables import (
            PostApiMonitorsBacktestDatasetResponse200RowsItemVariables,
        )

        d = dict(src_dict)
        row_id = d.pop("rowId")

        variables = PostApiMonitorsBacktestDatasetResponse200RowsItemVariables.from_dict(d.pop("variables"))

        status = PostApiMonitorsBacktestDatasetResponse200RowsItemStatus(d.pop("status"))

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

        def _parse_cost_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        cost_usd = _parse_cost_usd(d.pop("costUsd"))

        def _parse_expected(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        expected = _parse_expected(d.pop("expected"))

        def _parse_agrees(data: object) -> bool | None:
            if data is None:
                return data
            return cast(bool | None, data)

        agrees = _parse_agrees(d.pop("agrees"))

        post_api_monitors_backtest_dataset_response_200_rows_item = cls(
            row_id=row_id,
            variables=variables,
            status=status,
            passed=passed,
            score=score,
            label=label,
            details=details,
            cost_usd=cost_usd,
            expected=expected,
            agrees=agrees,
        )

        return post_api_monitors_backtest_dataset_response_200_rows_item
