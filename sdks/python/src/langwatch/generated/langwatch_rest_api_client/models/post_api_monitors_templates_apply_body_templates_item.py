from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyBodyTemplatesItem")


@_attrs_define
class PostApiMonitorsTemplatesApplyBodyTemplatesItem:
    """
    Attributes:
        template_id (str):
        span (str | Unset):
    """

    template_id: str
    span: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        template_id = self.template_id

        span = self.span

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "templateId": template_id,
            }
        )
        if span is not UNSET:
            field_dict["span"] = span

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        template_id = d.pop("templateId")

        span = d.pop("span", UNSET)

        post_api_monitors_templates_apply_body_templates_item = cls(
            template_id=template_id,
            span=span,
        )

        return post_api_monitors_templates_apply_body_templates_item
