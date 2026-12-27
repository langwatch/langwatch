from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_backtest_dataset_response_200_agreement import (
        PostApiMonitorsBacktestDatasetResponse200Agreement,
    )
    from ..models.post_api_monitors_backtest_dataset_response_200_rows_item import (
        PostApiMonitorsBacktestDatasetResponse200RowsItem,
    )


T = TypeVar("T", bound="PostApiMonitorsBacktestDatasetResponse200")


@_attrs_define
class PostApiMonitorsBacktestDatasetResponse200:
    """
    Attributes:
        rows (list[PostApiMonitorsBacktestDatasetResponse200RowsItem]):
        row_count (int):
        agreement (PostApiMonitorsBacktestDatasetResponse200Agreement):
        total_cost_usd (float | None): What the calls that answered cost, in USD. null when no call's cost could be
            read; with some unread, unknownCostCalls counts them.
        has_late_costs (bool): Whether a call was still running when the 60 seconds of the request ended. Its cost is
            recorded once it finishes.
        limit_usd (float | None): The spending limit that was sent; null for an evaluator that costs nothing.
        judge_calls (int): How many judge calls were started.
        unknown_cost_calls (int): Calls that may have cost money and answered no cost. They are not in totalCostUsd.
        stopped_at_limit (bool): Whether rows were left unjudged, as skipped, because of limitUsd.
        content_hidden (bool | Unset): true when the project hides captured content from this key.
    """

    rows: list[PostApiMonitorsBacktestDatasetResponse200RowsItem]
    row_count: int
    agreement: PostApiMonitorsBacktestDatasetResponse200Agreement
    total_cost_usd: float | None
    has_late_costs: bool
    limit_usd: float | None
    judge_calls: int
    unknown_cost_calls: int
    stopped_at_limit: bool
    content_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        rows = []
        for rows_item_data in self.rows:
            rows_item = rows_item_data.to_dict()
            rows.append(rows_item)

        row_count = self.row_count

        agreement = self.agreement.to_dict()

        total_cost_usd: float | None
        total_cost_usd = self.total_cost_usd

        has_late_costs = self.has_late_costs

        limit_usd: float | None
        limit_usd = self.limit_usd

        judge_calls = self.judge_calls

        unknown_cost_calls = self.unknown_cost_calls

        stopped_at_limit = self.stopped_at_limit

        content_hidden = self.content_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "rows": rows,
                "rowCount": row_count,
                "agreement": agreement,
                "totalCostUsd": total_cost_usd,
                "hasLateCosts": has_late_costs,
                "limitUsd": limit_usd,
                "judgeCalls": judge_calls,
                "unknownCostCalls": unknown_cost_calls,
                "stoppedAtLimit": stopped_at_limit,
            }
        )
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_backtest_dataset_response_200_agreement import (
            PostApiMonitorsBacktestDatasetResponse200Agreement,
        )
        from ..models.post_api_monitors_backtest_dataset_response_200_rows_item import (
            PostApiMonitorsBacktestDatasetResponse200RowsItem,
        )

        d = dict(src_dict)
        rows = []
        _rows = d.pop("rows")
        for rows_item_data in _rows:
            rows_item = PostApiMonitorsBacktestDatasetResponse200RowsItem.from_dict(rows_item_data)

            rows.append(rows_item)

        row_count = d.pop("rowCount")

        agreement = PostApiMonitorsBacktestDatasetResponse200Agreement.from_dict(d.pop("agreement"))

        def _parse_total_cost_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        total_cost_usd = _parse_total_cost_usd(d.pop("totalCostUsd"))

        has_late_costs = d.pop("hasLateCosts")

        def _parse_limit_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        limit_usd = _parse_limit_usd(d.pop("limitUsd"))

        judge_calls = d.pop("judgeCalls")

        unknown_cost_calls = d.pop("unknownCostCalls")

        stopped_at_limit = d.pop("stoppedAtLimit")

        content_hidden = d.pop("contentHidden", UNSET)

        post_api_monitors_backtest_dataset_response_200 = cls(
            rows=rows,
            row_count=row_count,
            agreement=agreement,
            total_cost_usd=total_cost_usd,
            has_late_costs=has_late_costs,
            limit_usd=limit_usd,
            judge_calls=judge_calls,
            unknown_cost_calls=unknown_cost_calls,
            stopped_at_limit=stopped_at_limit,
            content_hidden=content_hidden,
        )

        return post_api_monitors_backtest_dataset_response_200
