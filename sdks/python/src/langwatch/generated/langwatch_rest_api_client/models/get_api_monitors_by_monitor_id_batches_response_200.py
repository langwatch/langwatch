from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_batches_response_200_batches_item import (
        GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdBatchesResponse200")


@_attrs_define
class GetApiMonitorsByMonitorIdBatchesResponse200:
    """
    Attributes:
        monitor_id (str):
        batches (list[GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem]):
        content_hidden (bool | Unset):
    """

    monitor_id: str
    batches: list[GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem]
    content_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        monitor_id = self.monitor_id

        batches = []
        for batches_item_data in self.batches:
            batches_item = batches_item_data.to_dict()
            batches.append(batches_item)

        content_hidden = self.content_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "monitorId": monitor_id,
                "batches": batches,
            }
        )
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_batches_response_200_batches_item import (
            GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem,
        )

        d = dict(src_dict)
        monitor_id = d.pop("monitorId")

        batches = []
        _batches = d.pop("batches")
        for batches_item_data in _batches:
            batches_item = GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem.from_dict(batches_item_data)

            batches.append(batches_item)

        content_hidden = d.pop("contentHidden", UNSET)

        get_api_monitors_by_monitor_id_batches_response_200 = cls(
            monitor_id=monitor_id,
            batches=batches,
            content_hidden=content_hidden,
        )

        return get_api_monitors_by_monitor_id_batches_response_200
