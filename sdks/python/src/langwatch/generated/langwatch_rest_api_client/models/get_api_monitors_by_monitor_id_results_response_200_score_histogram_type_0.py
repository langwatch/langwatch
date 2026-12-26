from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0_bins_item import (
        GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0:
    """
    Attributes:
        min_ (float):
        max_ (float):
        bins (list[GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem]):
    """

    min_: float
    max_: float
    bins: list[GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem]

    def to_dict(self) -> dict[str, Any]:
        min_ = self.min_

        max_ = self.max_

        bins = []
        for bins_item_data in self.bins:
            bins_item = bins_item_data.to_dict()
            bins.append(bins_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "min": min_,
                "max": max_,
                "bins": bins,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0_bins_item import (
            GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem,
        )

        d = dict(src_dict)
        min_ = d.pop("min")

        max_ = d.pop("max")

        bins = []
        _bins = d.pop("bins")
        for bins_item_data in _bins:
            bins_item = GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem.from_dict(bins_item_data)

            bins.append(bins_item)

        get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0 = cls(
            min_=min_,
            max_=max_,
            bins=bins,
        )

        return get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0
