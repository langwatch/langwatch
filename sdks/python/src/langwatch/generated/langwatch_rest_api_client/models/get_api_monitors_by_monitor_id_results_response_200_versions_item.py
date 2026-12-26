from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item import (
        GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem,
    )
    from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item_totals import (
        GetApiMonitorsByMonitorIdResultsResponse200VersionsItemTotals,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200VersionsItem")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200VersionsItem:
    """
    Attributes:
        version (int | None):
        first_run_at (int):
        last_run_at (int):
        totals (GetApiMonitorsByMonitorIdResultsResponse200VersionsItemTotals):
        series (list[GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem]):
    """

    version: int | None
    first_run_at: int
    last_run_at: int
    totals: GetApiMonitorsByMonitorIdResultsResponse200VersionsItemTotals
    series: list[GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem]

    def to_dict(self) -> dict[str, Any]:
        version: int | None
        version = self.version

        first_run_at = self.first_run_at

        last_run_at = self.last_run_at

        totals = self.totals.to_dict()

        series = []
        for series_item_data in self.series:
            series_item = series_item_data.to_dict()
            series.append(series_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "version": version,
                "firstRunAt": first_run_at,
                "lastRunAt": last_run_at,
                "totals": totals,
                "series": series,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item import (
            GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem,
        )
        from ..models.get_api_monitors_by_monitor_id_results_response_200_versions_item_totals import (
            GetApiMonitorsByMonitorIdResultsResponse200VersionsItemTotals,
        )

        d = dict(src_dict)

        def _parse_version(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        version = _parse_version(d.pop("version"))

        first_run_at = d.pop("firstRunAt")

        last_run_at = d.pop("lastRunAt")

        totals = GetApiMonitorsByMonitorIdResultsResponse200VersionsItemTotals.from_dict(d.pop("totals"))

        series = []
        _series = d.pop("series")
        for series_item_data in _series:
            series_item = GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItem.from_dict(series_item_data)

            series.append(series_item)

        get_api_monitors_by_monitor_id_results_response_200_versions_item = cls(
            version=version,
            first_run_at=first_run_at,
            last_run_at=last_run_at,
            totals=totals,
            series=series,
        )

        return get_api_monitors_by_monitor_id_results_response_200_versions_item
