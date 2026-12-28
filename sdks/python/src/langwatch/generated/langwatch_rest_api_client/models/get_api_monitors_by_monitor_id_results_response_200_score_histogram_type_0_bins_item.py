from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200ScoreHistogramType0BinsItem:
    """
    Attributes:
        from_ (float):
        to (float):
        count (int):
    """

    from_: float
    to: float
    count: int

    def to_dict(self) -> dict[str, Any]:
        from_ = self.from_

        to = self.to

        count = self.count

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "from": from_,
                "to": to,
                "count": count,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        from_ = d.pop("from")

        to = d.pop("to")

        count = d.pop("count")

        get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0_bins_item = cls(
            from_=from_,
            to=to,
            count=count,
        )

        return get_api_monitors_by_monitor_id_results_response_200_score_histogram_type_0_bins_item
