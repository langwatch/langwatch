from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item_labels_item import (
        GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem:
    """
    Attributes:
        runs (int):
        errors (int):
        skipped (int):
        passed (int):
        pass_count (int):
        matched (int):
        pass_rate (float | None):
        score_count (int):
        mean_score (float | None):
        labels (list[GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem]):
        cost_usd (float | None):
        start (int):
    """

    runs: int
    errors: int
    skipped: int
    passed: int
    pass_count: int
    matched: int
    pass_rate: float | None
    score_count: int
    mean_score: float | None
    labels: list[GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem]
    cost_usd: float | None
    start: int

    def to_dict(self) -> dict[str, Any]:
        runs = self.runs

        errors = self.errors

        skipped = self.skipped

        passed = self.passed

        pass_count = self.pass_count

        matched = self.matched

        pass_rate: float | None
        pass_rate = self.pass_rate

        score_count = self.score_count

        mean_score: float | None
        mean_score = self.mean_score

        labels = []
        for labels_item_data in self.labels:
            labels_item = labels_item_data.to_dict()
            labels.append(labels_item)

        cost_usd: float | None
        cost_usd = self.cost_usd

        start = self.start

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "runs": runs,
                "errors": errors,
                "skipped": skipped,
                "passed": passed,
                "passCount": pass_count,
                "matched": matched,
                "passRate": pass_rate,
                "scoreCount": score_count,
                "meanScore": mean_score,
                "labels": labels,
                "costUsd": cost_usd,
                "start": start,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item_labels_item import (
            GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem,
        )

        d = dict(src_dict)
        runs = d.pop("runs")

        errors = d.pop("errors")

        skipped = d.pop("skipped")

        passed = d.pop("passed")

        pass_count = d.pop("passCount")

        matched = d.pop("matched")

        def _parse_pass_rate(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        pass_rate = _parse_pass_rate(d.pop("passRate"))

        score_count = d.pop("scoreCount")

        def _parse_mean_score(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        mean_score = _parse_mean_score(d.pop("meanScore"))

        labels = []
        _labels = d.pop("labels")
        for labels_item_data in _labels:
            labels_item = GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem.from_dict(
                labels_item_data
            )

            labels.append(labels_item)

        def _parse_cost_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        cost_usd = _parse_cost_usd(d.pop("costUsd"))

        start = d.pop("start")

        get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item = cls(
            runs=runs,
            errors=errors,
            skipped=skipped,
            passed=passed,
            pass_count=pass_count,
            matched=matched,
            pass_rate=pass_rate,
            score_count=score_count,
            mean_score=mean_score,
            labels=labels,
            cost_usd=cost_usd,
            start=start,
        )

        return get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item
