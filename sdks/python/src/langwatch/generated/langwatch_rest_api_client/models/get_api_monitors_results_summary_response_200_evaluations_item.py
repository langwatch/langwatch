from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_results_summary_response_200_evaluations_item_metric_type_0 import (
    GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_results_summary_response_200_evaluations_item_days_item import (
        GetApiMonitorsResultsSummaryResponse200EvaluationsItemDaysItem,
    )
    from ..models.get_api_monitors_results_summary_response_200_evaluations_item_totals import (
        GetApiMonitorsResultsSummaryResponse200EvaluationsItemTotals,
    )


T = TypeVar("T", bound="GetApiMonitorsResultsSummaryResponse200EvaluationsItem")


@_attrs_define
class GetApiMonitorsResultsSummaryResponse200EvaluationsItem:
    """
    Attributes:
        monitor_id (str):
        metric (GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0 | None):
        totals (GetApiMonitorsResultsSummaryResponse200EvaluationsItemTotals):
        days (list[GetApiMonitorsResultsSummaryResponse200EvaluationsItemDaysItem]):
        runs_per_day (float):
        cost_per_day_usd (float | None):
        prompt_cache_share (float | None):
        capped_until (int | None):
        stop_waits_for_raise (bool | Unset):
        last_run_at (int | None | Unset):
        late_traces (int | Unset):
        top_skip_reason (None | str | Unset):
        top_skip_code (None | str | Unset):
    """

    monitor_id: str
    metric: GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0 | None
    totals: GetApiMonitorsResultsSummaryResponse200EvaluationsItemTotals
    days: list[GetApiMonitorsResultsSummaryResponse200EvaluationsItemDaysItem]
    runs_per_day: float
    cost_per_day_usd: float | None
    prompt_cache_share: float | None
    capped_until: int | None
    stop_waits_for_raise: bool | Unset = UNSET
    last_run_at: int | None | Unset = UNSET
    late_traces: int | Unset = UNSET
    top_skip_reason: None | str | Unset = UNSET
    top_skip_code: None | str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        monitor_id = self.monitor_id

        metric: None | str
        if isinstance(self.metric, GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0):
            metric = self.metric.value
        else:
            metric = self.metric

        totals = self.totals.to_dict()

        days = []
        for days_item_data in self.days:
            days_item = days_item_data.to_dict()
            days.append(days_item)

        runs_per_day = self.runs_per_day

        cost_per_day_usd: float | None
        cost_per_day_usd = self.cost_per_day_usd

        prompt_cache_share: float | None
        prompt_cache_share = self.prompt_cache_share

        capped_until: int | None
        capped_until = self.capped_until

        stop_waits_for_raise = self.stop_waits_for_raise

        last_run_at: int | None | Unset
        if isinstance(self.last_run_at, Unset):
            last_run_at = UNSET
        else:
            last_run_at = self.last_run_at

        late_traces = self.late_traces

        top_skip_reason: None | str | Unset
        if isinstance(self.top_skip_reason, Unset):
            top_skip_reason = UNSET
        else:
            top_skip_reason = self.top_skip_reason

        top_skip_code: None | str | Unset
        if isinstance(self.top_skip_code, Unset):
            top_skip_code = UNSET
        else:
            top_skip_code = self.top_skip_code

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "monitorId": monitor_id,
                "metric": metric,
                "totals": totals,
                "days": days,
                "runsPerDay": runs_per_day,
                "costPerDayUsd": cost_per_day_usd,
                "promptCacheShare": prompt_cache_share,
                "cappedUntil": capped_until,
            }
        )
        if stop_waits_for_raise is not UNSET:
            field_dict["stopWaitsForRaise"] = stop_waits_for_raise
        if last_run_at is not UNSET:
            field_dict["lastRunAt"] = last_run_at
        if late_traces is not UNSET:
            field_dict["lateTraces"] = late_traces
        if top_skip_reason is not UNSET:
            field_dict["topSkipReason"] = top_skip_reason
        if top_skip_code is not UNSET:
            field_dict["topSkipCode"] = top_skip_code

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_results_summary_response_200_evaluations_item_days_item import (
            GetApiMonitorsResultsSummaryResponse200EvaluationsItemDaysItem,
        )
        from ..models.get_api_monitors_results_summary_response_200_evaluations_item_totals import (
            GetApiMonitorsResultsSummaryResponse200EvaluationsItemTotals,
        )

        d = dict(src_dict)
        monitor_id = d.pop("monitorId")

        def _parse_metric(data: object) -> GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                metric_type_0 = GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0(data)

                return metric_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsResultsSummaryResponse200EvaluationsItemMetricType0 | None, data)

        metric = _parse_metric(d.pop("metric"))

        totals = GetApiMonitorsResultsSummaryResponse200EvaluationsItemTotals.from_dict(d.pop("totals"))

        days = []
        _days = d.pop("days")
        for days_item_data in _days:
            days_item = GetApiMonitorsResultsSummaryResponse200EvaluationsItemDaysItem.from_dict(days_item_data)

            days.append(days_item)

        runs_per_day = d.pop("runsPerDay")

        def _parse_cost_per_day_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        cost_per_day_usd = _parse_cost_per_day_usd(d.pop("costPerDayUsd"))

        def _parse_prompt_cache_share(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        prompt_cache_share = _parse_prompt_cache_share(d.pop("promptCacheShare"))

        def _parse_capped_until(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        capped_until = _parse_capped_until(d.pop("cappedUntil"))

        stop_waits_for_raise = d.pop("stopWaitsForRaise", UNSET)

        def _parse_last_run_at(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        last_run_at = _parse_last_run_at(d.pop("lastRunAt", UNSET))

        late_traces = d.pop("lateTraces", UNSET)

        def _parse_top_skip_reason(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        top_skip_reason = _parse_top_skip_reason(d.pop("topSkipReason", UNSET))

        def _parse_top_skip_code(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        top_skip_code = _parse_top_skip_code(d.pop("topSkipCode", UNSET))

        get_api_monitors_results_summary_response_200_evaluations_item = cls(
            monitor_id=monitor_id,
            metric=metric,
            totals=totals,
            days=days,
            runs_per_day=runs_per_day,
            cost_per_day_usd=cost_per_day_usd,
            prompt_cache_share=prompt_cache_share,
            capped_until=capped_until,
            stop_waits_for_raise=stop_waits_for_raise,
            last_run_at=last_run_at,
            late_traces=late_traces,
            top_skip_reason=top_skip_reason,
            top_skip_code=top_skip_code,
        )

        return get_api_monitors_results_summary_response_200_evaluations_item
