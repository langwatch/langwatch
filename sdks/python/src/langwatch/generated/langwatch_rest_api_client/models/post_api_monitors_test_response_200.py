from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_test_response_200_agreement import PostApiMonitorsTestResponse200Agreement
    from ..models.post_api_monitors_test_response_200_traces_item import PostApiMonitorsTestResponse200TracesItem
    from ..models.post_api_monitors_test_response_200_window import PostApiMonitorsTestResponse200Window


T = TypeVar("T", bound="PostApiMonitorsTestResponse200")


@_attrs_define
class PostApiMonitorsTestResponse200:
    """
    Attributes:
        window (PostApiMonitorsTestResponse200Window):
        traces (list[PostApiMonitorsTestResponse200TracesItem]):
        has_more (bool):
        total_cost_usd (float | None): What the calls that answered cost, in USD. null when no call's cost could be
            read; with some unread, unknownCostCalls counts them.
        has_late_costs (bool): Whether a call that had not answered within the 60 seconds of the request was still
            running when the total was counted. Its cost is recorded once it finishes.
        limit_usd (float | None): The spending limit that was sent; null for an evaluator that costs nothing.
        judge_calls (int): How many judge calls were started.
        unknown_cost_calls (int): Calls that may have cost money and answered no cost. They are not in totalCostUsd.
        stopped_at_limit (bool): Whether rows were left unjudged, as skipped, because of limitUsd.
        agreement (PostApiMonitorsTestResponse200Agreement | Unset): With monitorId: how many answers match the ones the
            saved evaluation stored for the same traces, of those that could be compared. Left out without monitorId, for
            topics, and when the stored answers could not be read.
        content_hidden (bool | Unset): true when the project hides captured content from this key.
    """

    window: PostApiMonitorsTestResponse200Window
    traces: list[PostApiMonitorsTestResponse200TracesItem]
    has_more: bool
    total_cost_usd: float | None
    has_late_costs: bool
    limit_usd: float | None
    judge_calls: int
    unknown_cost_calls: int
    stopped_at_limit: bool
    agreement: PostApiMonitorsTestResponse200Agreement | Unset = UNSET
    content_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        window = self.window.to_dict()

        traces = []
        for traces_item_data in self.traces:
            traces_item = traces_item_data.to_dict()
            traces.append(traces_item)

        has_more = self.has_more

        total_cost_usd: float | None
        total_cost_usd = self.total_cost_usd

        has_late_costs = self.has_late_costs

        limit_usd: float | None
        limit_usd = self.limit_usd

        judge_calls = self.judge_calls

        unknown_cost_calls = self.unknown_cost_calls

        stopped_at_limit = self.stopped_at_limit

        agreement: dict[str, Any] | Unset = UNSET
        if not isinstance(self.agreement, Unset):
            agreement = self.agreement.to_dict()

        content_hidden = self.content_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "window": window,
                "traces": traces,
                "hasMore": has_more,
                "totalCostUsd": total_cost_usd,
                "hasLateCosts": has_late_costs,
                "limitUsd": limit_usd,
                "judgeCalls": judge_calls,
                "unknownCostCalls": unknown_cost_calls,
                "stoppedAtLimit": stopped_at_limit,
            }
        )
        if agreement is not UNSET:
            field_dict["agreement"] = agreement
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_test_response_200_agreement import PostApiMonitorsTestResponse200Agreement
        from ..models.post_api_monitors_test_response_200_traces_item import PostApiMonitorsTestResponse200TracesItem
        from ..models.post_api_monitors_test_response_200_window import PostApiMonitorsTestResponse200Window

        d = dict(src_dict)
        window = PostApiMonitorsTestResponse200Window.from_dict(d.pop("window"))

        traces = []
        _traces = d.pop("traces")
        for traces_item_data in _traces:
            traces_item = PostApiMonitorsTestResponse200TracesItem.from_dict(traces_item_data)

            traces.append(traces_item)

        has_more = d.pop("hasMore")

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

        _agreement = d.pop("agreement", UNSET)
        agreement: PostApiMonitorsTestResponse200Agreement | Unset
        if isinstance(_agreement, Unset):
            agreement = UNSET
        else:
            agreement = PostApiMonitorsTestResponse200Agreement.from_dict(_agreement)

        content_hidden = d.pop("contentHidden", UNSET)

        post_api_monitors_test_response_200 = cls(
            window=window,
            traces=traces,
            has_more=has_more,
            total_cost_usd=total_cost_usd,
            has_late_costs=has_late_costs,
            limit_usd=limit_usd,
            judge_calls=judge_calls,
            unknown_cost_calls=unknown_cost_calls,
            stopped_at_limit=stopped_at_limit,
            agreement=agreement,
            content_hidden=content_hidden,
        )

        return post_api_monitors_test_response_200
