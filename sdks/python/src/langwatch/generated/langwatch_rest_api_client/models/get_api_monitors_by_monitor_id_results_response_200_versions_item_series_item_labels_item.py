from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200VersionsItemSeriesItemLabelsItem:
    """
    Attributes:
        label (str):
        count (int):
        share (float):
        grouped (bool):
    """

    label: str
    count: int
    share: float
    grouped: bool

    def to_dict(self) -> dict[str, Any]:
        label = self.label

        count = self.count

        share = self.share

        grouped = self.grouped

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "label": label,
                "count": count,
                "share": share,
                "grouped": grouped,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        label = d.pop("label")

        count = d.pop("count")

        share = d.pop("share")

        grouped = d.pop("grouped")

        get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item_labels_item = cls(
            label=label,
            count=count,
            share=share,
            grouped=grouped,
        )

        return get_api_monitors_by_monitor_id_results_response_200_versions_item_series_item_labels_item
