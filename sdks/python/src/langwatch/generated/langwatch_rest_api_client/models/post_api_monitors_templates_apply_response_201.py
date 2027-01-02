from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_templates_apply_response_201_created_item import (
        PostApiMonitorsTemplatesApplyResponse201CreatedItem,
    )
    from ..models.post_api_monitors_templates_apply_response_201_warnings_item import (
        PostApiMonitorsTemplatesApplyResponse201WarningsItem,
    )


T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyResponse201")


@_attrs_define
class PostApiMonitorsTemplatesApplyResponse201:
    """
    Attributes:
        created (list[PostApiMonitorsTemplatesApplyResponse201CreatedItem]):
        warnings (list[PostApiMonitorsTemplatesApplyResponse201WarningsItem] | Unset): Present when the model just saved
            shuts down within 30 days. On a prompt, also when it was shut down already.
    """

    created: list[PostApiMonitorsTemplatesApplyResponse201CreatedItem]
    warnings: list[PostApiMonitorsTemplatesApplyResponse201WarningsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        created = []
        for created_item_data in self.created:
            created_item = created_item_data.to_dict()
            created.append(created_item)

        warnings: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.warnings, Unset):
            warnings = []
            for warnings_item_data in self.warnings:
                warnings_item = warnings_item_data.to_dict()
                warnings.append(warnings_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "created": created,
            }
        )
        if warnings is not UNSET:
            field_dict["warnings"] = warnings

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_templates_apply_response_201_created_item import (
            PostApiMonitorsTemplatesApplyResponse201CreatedItem,
        )
        from ..models.post_api_monitors_templates_apply_response_201_warnings_item import (
            PostApiMonitorsTemplatesApplyResponse201WarningsItem,
        )

        d = dict(src_dict)
        created = []
        _created = d.pop("created")
        for created_item_data in _created:
            created_item = PostApiMonitorsTemplatesApplyResponse201CreatedItem.from_dict(created_item_data)

            created.append(created_item)

        _warnings = d.pop("warnings", UNSET)
        warnings: list[PostApiMonitorsTemplatesApplyResponse201WarningsItem] | Unset = UNSET
        if _warnings is not UNSET:
            warnings = []
            for warnings_item_data in _warnings:
                warnings_item = PostApiMonitorsTemplatesApplyResponse201WarningsItem.from_dict(warnings_item_data)

                warnings.append(warnings_item)

        post_api_monitors_templates_apply_response_201 = cls(
            created=created,
            warnings=warnings,
        )

        return post_api_monitors_templates_apply_response_201
