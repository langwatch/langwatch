from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_results_latest_response_200_results_item import (
        GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsLatestResponse200")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsLatestResponse200:
    """
    Attributes:
        results (list[GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem]):
        content_hidden (bool | Unset):
    """

    results: list[GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem]
    content_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        results = []
        for results_item_data in self.results:
            results_item = results_item_data.to_dict()
            results.append(results_item)

        content_hidden = self.content_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "results": results,
            }
        )
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_results_latest_response_200_results_item import (
            GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem,
        )

        d = dict(src_dict)
        results = []
        _results = d.pop("results")
        for results_item_data in _results:
            results_item = GetApiMonitorsByMonitorIdResultsLatestResponse200ResultsItem.from_dict(results_item_data)

            results.append(results_item)

        content_hidden = d.pop("contentHidden", UNSET)

        get_api_monitors_by_monitor_id_results_latest_response_200 = cls(
            results=results,
            content_hidden=content_hidden,
        )

        return get_api_monitors_by_monitor_id_results_latest_response_200
