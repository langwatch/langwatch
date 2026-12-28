from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_topics_response_200_topics_item_resolved_type_0 import (
        GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem")


@_attrs_define
class GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem:
    """
    Attributes:
        name (str):
        items (int):
        share (float):
        resolved (GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0 | None):
    """

    name: str
    items: int
    share: float
    resolved: GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0 | None

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_monitors_by_monitor_id_topics_response_200_topics_item_resolved_type_0 import (
            GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0,
        )

        name = self.name

        items = self.items

        share = self.share

        resolved: dict[str, Any] | None
        if isinstance(self.resolved, GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0):
            resolved = self.resolved.to_dict()
        else:
            resolved = self.resolved

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
                "items": items,
                "share": share,
                "resolved": resolved,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_topics_response_200_topics_item_resolved_type_0 import (
            GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0,
        )

        d = dict(src_dict)
        name = d.pop("name")

        items = d.pop("items")

        share = d.pop("share")

        def _parse_resolved(data: object) -> GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                resolved_type_0 = GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0.from_dict(data)

                return resolved_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0 | None, data)

        resolved = _parse_resolved(d.pop("resolved"))

        get_api_monitors_by_monitor_id_topics_response_200_topics_item = cls(
            name=name,
            items=items,
            share=share,
            resolved=resolved,
        )

        return get_api_monitors_by_monitor_id_topics_response_200_topics_item
