from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_response_200_type_0_matched_unit import (
    PostApiMonitorsEstimateResponse200Type0MatchedUnit,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_estimate_response_200_type_0_calls import (
        PostApiMonitorsEstimateResponse200Type0Calls,
    )
    from ..models.post_api_monitors_estimate_response_200_type_0_matched import (
        PostApiMonitorsEstimateResponse200Type0Matched,
    )
    from ..models.post_api_monitors_estimate_response_200_type_0_pricing import (
        PostApiMonitorsEstimateResponse200Type0Pricing,
    )
    from ..models.post_api_monitors_estimate_response_200_type_0_traces import (
        PostApiMonitorsEstimateResponse200Type0Traces,
    )
    from ..models.post_api_monitors_estimate_response_200_type_0_window import (
        PostApiMonitorsEstimateResponse200Type0Window,
    )


T = TypeVar("T", bound="PostApiMonitorsEstimateResponse200Type0")


@_attrs_define
class PostApiMonitorsEstimateResponse200Type0:
    """
    Attributes:
        valid (bool):
        window (PostApiMonitorsEstimateResponse200Type0Window):
        traces (PostApiMonitorsEstimateResponse200Type0Traces):
        matched (PostApiMonitorsEstimateResponse200Type0Matched):
        calls (PostApiMonitorsEstimateResponse200Type0Calls):
        cost_per_call_usd (float | None):
        cost_per_day_usd (float | None):
        pricing (PostApiMonitorsEstimateResponse200Type0Pricing):
        counted_at (str):
        is_cached (bool):
        matched_unit (PostApiMonitorsEstimateResponse200Type0MatchedUnit | Unset): What matched counts: traces, or
            conversations.
    """

    valid: bool
    window: PostApiMonitorsEstimateResponse200Type0Window
    traces: PostApiMonitorsEstimateResponse200Type0Traces
    matched: PostApiMonitorsEstimateResponse200Type0Matched
    calls: PostApiMonitorsEstimateResponse200Type0Calls
    cost_per_call_usd: float | None
    cost_per_day_usd: float | None
    pricing: PostApiMonitorsEstimateResponse200Type0Pricing
    counted_at: str
    is_cached: bool
    matched_unit: PostApiMonitorsEstimateResponse200Type0MatchedUnit | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        valid = self.valid

        window = self.window.to_dict()

        traces = self.traces.to_dict()

        matched = self.matched.to_dict()

        calls = self.calls.to_dict()

        cost_per_call_usd: float | None
        cost_per_call_usd = self.cost_per_call_usd

        cost_per_day_usd: float | None
        cost_per_day_usd = self.cost_per_day_usd

        pricing = self.pricing.to_dict()

        counted_at = self.counted_at

        is_cached = self.is_cached

        matched_unit: str | Unset = UNSET
        if not isinstance(self.matched_unit, Unset):
            matched_unit = self.matched_unit.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "valid": valid,
                "window": window,
                "traces": traces,
                "matched": matched,
                "calls": calls,
                "costPerCallUsd": cost_per_call_usd,
                "costPerDayUsd": cost_per_day_usd,
                "pricing": pricing,
                "countedAt": counted_at,
                "isCached": is_cached,
            }
        )
        if matched_unit is not UNSET:
            field_dict["matchedUnit"] = matched_unit

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_estimate_response_200_type_0_calls import (
            PostApiMonitorsEstimateResponse200Type0Calls,
        )
        from ..models.post_api_monitors_estimate_response_200_type_0_matched import (
            PostApiMonitorsEstimateResponse200Type0Matched,
        )
        from ..models.post_api_monitors_estimate_response_200_type_0_pricing import (
            PostApiMonitorsEstimateResponse200Type0Pricing,
        )
        from ..models.post_api_monitors_estimate_response_200_type_0_traces import (
            PostApiMonitorsEstimateResponse200Type0Traces,
        )
        from ..models.post_api_monitors_estimate_response_200_type_0_window import (
            PostApiMonitorsEstimateResponse200Type0Window,
        )

        d = dict(src_dict)
        valid = d.pop("valid")

        window = PostApiMonitorsEstimateResponse200Type0Window.from_dict(d.pop("window"))

        traces = PostApiMonitorsEstimateResponse200Type0Traces.from_dict(d.pop("traces"))

        matched = PostApiMonitorsEstimateResponse200Type0Matched.from_dict(d.pop("matched"))

        calls = PostApiMonitorsEstimateResponse200Type0Calls.from_dict(d.pop("calls"))

        def _parse_cost_per_call_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        cost_per_call_usd = _parse_cost_per_call_usd(d.pop("costPerCallUsd"))

        def _parse_cost_per_day_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        cost_per_day_usd = _parse_cost_per_day_usd(d.pop("costPerDayUsd"))

        pricing = PostApiMonitorsEstimateResponse200Type0Pricing.from_dict(d.pop("pricing"))

        counted_at = d.pop("countedAt")

        is_cached = d.pop("isCached")

        _matched_unit = d.pop("matchedUnit", UNSET)
        matched_unit: PostApiMonitorsEstimateResponse200Type0MatchedUnit | Unset
        if isinstance(_matched_unit, Unset):
            matched_unit = UNSET
        else:
            matched_unit = PostApiMonitorsEstimateResponse200Type0MatchedUnit(_matched_unit)

        post_api_monitors_estimate_response_200_type_0 = cls(
            valid=valid,
            window=window,
            traces=traces,
            matched=matched,
            calls=calls,
            cost_per_call_usd=cost_per_call_usd,
            cost_per_day_usd=cost_per_day_usd,
            pricing=pricing,
            counted_at=counted_at,
            is_cached=is_cached,
            matched_unit=matched_unit,
        )

        return post_api_monitors_estimate_response_200_type_0
