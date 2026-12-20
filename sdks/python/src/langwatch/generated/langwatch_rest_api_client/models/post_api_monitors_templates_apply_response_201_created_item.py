from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyResponse201CreatedItem")


@_attrs_define
class PostApiMonitorsTemplatesApplyResponse201CreatedItem:
    """
    Attributes:
        template_id (str):
        monitor_id (str):
        evaluator_id (str):
        name (str):
    """

    template_id: str
    monitor_id: str
    evaluator_id: str
    name: str

    def to_dict(self) -> dict[str, Any]:
        template_id = self.template_id

        monitor_id = self.monitor_id

        evaluator_id = self.evaluator_id

        name = self.name

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "templateId": template_id,
                "monitorId": monitor_id,
                "evaluatorId": evaluator_id,
                "name": name,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        template_id = d.pop("templateId")

        monitor_id = d.pop("monitorId")

        evaluator_id = d.pop("evaluatorId")

        name = d.pop("name")

        post_api_monitors_templates_apply_response_201_created_item = cls(
            template_id=template_id,
            monitor_id=monitor_id,
            evaluator_id=evaluator_id,
            name=name,
        )

        return post_api_monitors_templates_apply_response_201_created_item
