from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.post_api_monitors_templates_apply_response_201_created_item import (
        PostApiMonitorsTemplatesApplyResponse201CreatedItem,
    )


T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyResponse201")


@_attrs_define
class PostApiMonitorsTemplatesApplyResponse201:
    """
    Attributes:
        created (list[PostApiMonitorsTemplatesApplyResponse201CreatedItem]):
    """

    created: list[PostApiMonitorsTemplatesApplyResponse201CreatedItem]

    def to_dict(self) -> dict[str, Any]:
        created = []
        for created_item_data in self.created:
            created_item = created_item_data.to_dict()
            created.append(created_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "created": created,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_templates_apply_response_201_created_item import (
            PostApiMonitorsTemplatesApplyResponse201CreatedItem,
        )

        d = dict(src_dict)
        created = []
        _created = d.pop("created")
        for created_item_data in _created:
            created_item = PostApiMonitorsTemplatesApplyResponse201CreatedItem.from_dict(created_item_data)

            created.append(created_item)

        post_api_monitors_templates_apply_response_201 = cls(
            created=created,
        )

        return post_api_monitors_templates_apply_response_201
