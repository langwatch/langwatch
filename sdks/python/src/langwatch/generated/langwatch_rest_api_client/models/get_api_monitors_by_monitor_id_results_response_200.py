from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_by_monitor_id_results_response_200_metric_type_0 import (
    GetApiMonitorsByMonitorIdResultsResponse200MetricType0,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_results_response_200_failure_reasons_item import (
        GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem,
    )
    from ..models.get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0 import (
        GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0,
    )
    from ..models.get_api_monitors_by_monitor_id_results_response_200_series_item import (
        GetApiMonitorsByMonitorIdResultsResponse200SeriesItem,
    )
    from ..models.get_api_monitors_by_monitor_id_results_response_200_totals import (
        GetApiMonitorsByMonitorIdResultsResponse200Totals,
    )
    from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item import (
        GetApiMonitorsByMonitorIdResultsResponse200VersionsItem,
    )
    from ..models.get_api_monitors_by_monitor_id_results_response_200_window import (
        GetApiMonitorsByMonitorIdResultsResponse200Window,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200:
    """
    Attributes:
        monitor_id (str):
        window (GetApiMonitorsByMonitorIdResultsResponse200Window):
        metric (GetApiMonitorsByMonitorIdResultsResponse200MetricType0 | None):
        totals (GetApiMonitorsByMonitorIdResultsResponse200Totals):
        series (list[GetApiMonitorsByMonitorIdResultsResponse200SeriesItem]):
        versions (list[GetApiMonitorsByMonitorIdResultsResponse200VersionsItem]):
        score_histogram (GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0 | None):
        failure_reasons (list[GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem] | Unset):
        late_traces (int | Unset):
        content_hidden (bool | Unset):
        cost_hidden (bool | Unset):
    """

    monitor_id: str
    window: GetApiMonitorsByMonitorIdResultsResponse200Window
    metric: GetApiMonitorsByMonitorIdResultsResponse200MetricType0 | None
    totals: GetApiMonitorsByMonitorIdResultsResponse200Totals
    series: list[GetApiMonitorsByMonitorIdResultsResponse200SeriesItem]
    versions: list[GetApiMonitorsByMonitorIdResultsResponse200VersionsItem]
    score_histogram: GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0 | None
    failure_reasons: list[GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem] | Unset = UNSET
    late_traces: int | Unset = UNSET
    content_hidden: bool | Unset = UNSET
    cost_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0 import (
            GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0,
        )

        monitor_id = self.monitor_id

        window = self.window.to_dict()

        metric: None | str
        if isinstance(self.metric, GetApiMonitorsByMonitorIdResultsResponse200MetricType0):
            metric = self.metric.value
        else:
            metric = self.metric

        totals = self.totals.to_dict()

        series = []
        for series_item_data in self.series:
            series_item = series_item_data.to_dict()
            series.append(series_item)

        versions = []
        for versions_item_data in self.versions:
            versions_item = versions_item_data.to_dict()
            versions.append(versions_item)

        score_histogram: dict[str, Any] | None
        if isinstance(self.score_histogram, GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0):
            score_histogram = self.score_histogram.to_dict()
        else:
            score_histogram = self.score_histogram

        failure_reasons: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.failure_reasons, Unset):
            failure_reasons = []
            for failure_reasons_item_data in self.failure_reasons:
                failure_reasons_item = failure_reasons_item_data.to_dict()
                failure_reasons.append(failure_reasons_item)

        late_traces = self.late_traces

        content_hidden = self.content_hidden

        cost_hidden = self.cost_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "monitorId": monitor_id,
                "window": window,
                "metric": metric,
                "totals": totals,
                "series": series,
                "versions": versions,
                "scoreHistogram": score_histogram,
            }
        )
        if failure_reasons is not UNSET:
            field_dict["failureReasons"] = failure_reasons
        if late_traces is not UNSET:
            field_dict["lateTraces"] = late_traces
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden
        if cost_hidden is not UNSET:
            field_dict["costHidden"] = cost_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_results_response_200_failure_reasons_item import (
            GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem,
        )
        from ..models.get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0 import (
            GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0,
        )
        from ..models.get_api_monitors_by_monitor_id_results_response_200_series_item import (
            GetApiMonitorsByMonitorIdResultsResponse200SeriesItem,
        )
        from ..models.get_api_monitors_by_monitor_id_results_response_200_totals import (
            GetApiMonitorsByMonitorIdResultsResponse200Totals,
        )
        from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item import (
            GetApiMonitorsByMonitorIdResultsResponse200VersionsItem,
        )
        from ..models.get_api_monitors_by_monitor_id_results_response_200_window import (
            GetApiMonitorsByMonitorIdResultsResponse200Window,
        )

        d = dict(src_dict)
        monitor_id = d.pop("monitorId")

        window = GetApiMonitorsByMonitorIdResultsResponse200Window.from_dict(d.pop("window"))

        def _parse_metric(data: object) -> GetApiMonitorsByMonitorIdResultsResponse200MetricType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                metric_type_0 = GetApiMonitorsByMonitorIdResultsResponse200MetricType0(data)

                return metric_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsByMonitorIdResultsResponse200MetricType0 | None, data)

        metric = _parse_metric(d.pop("metric"))

        totals = GetApiMonitorsByMonitorIdResultsResponse200Totals.from_dict(d.pop("totals"))

        series = []
        _series = d.pop("series")
        for series_item_data in _series:
            series_item = GetApiMonitorsByMonitorIdResultsResponse200SeriesItem.from_dict(series_item_data)

            series.append(series_item)

        versions = []
        _versions = d.pop("versions")
        for versions_item_data in _versions:
            versions_item = GetApiMonitorsByMonitorIdResultsResponse200VersionsItem.from_dict(versions_item_data)

            versions.append(versions_item)

        def _parse_score_histogram(
            data: object,
        ) -> GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                score_histogram_type_0 = GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0.from_dict(data)

                return score_histogram_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0 | None, data)

        score_histogram = _parse_score_histogram(d.pop("scoreHistogram"))

        _failure_reasons = d.pop("failureReasons", UNSET)
        failure_reasons: list[GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem] | Unset = UNSET
        if _failure_reasons is not UNSET:
            failure_reasons = []
            for failure_reasons_item_data in _failure_reasons:
                failure_reasons_item = GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem.from_dict(
                    failure_reasons_item_data
                )

                failure_reasons.append(failure_reasons_item)

        late_traces = d.pop("lateTraces", UNSET)

        content_hidden = d.pop("contentHidden", UNSET)

        cost_hidden = d.pop("costHidden", UNSET)

        get_api_monitors_by_monitor_id_results_response_200 = cls(
            monitor_id=monitor_id,
            window=window,
            metric=metric,
            totals=totals,
            series=series,
            versions=versions,
            score_histogram=score_histogram,
            failure_reasons=failure_reasons,
            late_traces=late_traces,
            content_hidden=content_hidden,
            cost_hidden=cost_hidden,
        )

        return get_api_monitors_by_monitor_id_results_response_200
