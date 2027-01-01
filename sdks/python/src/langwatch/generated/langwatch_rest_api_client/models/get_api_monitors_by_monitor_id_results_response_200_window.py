from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_monitors_by_monitor_id_results_response_200_window_granularity import (
    GetApiMonitorsByMonitorIdResultsResponse200WindowGranularity,
)

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200Window")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200Window:
    """
    Attributes:
        start (int):
        end (int):
        time_zone (str):
        granularity (GetApiMonitorsByMonitorIdResultsResponse200WindowGranularity):
    """

    start: int
    end: int
    time_zone: str
    granularity: GetApiMonitorsByMonitorIdResultsResponse200WindowGranularity

    def to_dict(self) -> dict[str, Any]:
        start = self.start

        end = self.end

        time_zone = self.time_zone

        granularity = self.granularity.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "start": start,
                "end": end,
                "timeZone": time_zone,
                "granularity": granularity,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        start = d.pop("start")

        end = d.pop("end")

        time_zone = d.pop("timeZone")

        granularity = GetApiMonitorsByMonitorIdResultsResponse200WindowGranularity(d.pop("granularity"))

        get_api_monitors_by_monitor_id_results_response_200_window = cls(
            start=start,
            end=end,
            time_zone=time_zone,
            granularity=granularity,
        )

        return get_api_monitors_by_monitor_id_results_response_200_window
