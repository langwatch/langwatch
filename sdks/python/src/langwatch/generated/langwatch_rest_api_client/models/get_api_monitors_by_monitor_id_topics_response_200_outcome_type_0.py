from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0")


@_attrs_define
class GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0:
    """
    Attributes:
        monitor_id (str):
        name (str):
        shared_items (int):
    """

    monitor_id: str
    name: str
    shared_items: int

    def to_dict(self) -> dict[str, Any]:
        monitor_id = self.monitor_id

        name = self.name

        shared_items = self.shared_items

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "monitorId": monitor_id,
                "name": name,
                "sharedItems": shared_items,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        monitor_id = d.pop("monitorId")

        name = d.pop("name")

        shared_items = d.pop("sharedItems")

        get_api_monitors_by_monitor_id_topics_response_200_outcome_type_0 = cls(
            monitor_id=monitor_id,
            name=name,
            shared_items=shared_items,
        )

        return get_api_monitors_by_monitor_id_topics_response_200_outcome_type_0
