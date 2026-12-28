from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_templates_apply_body_models import PostApiMonitorsTemplatesApplyBodyModels
    from ..models.post_api_monitors_templates_apply_body_templates_item import (
        PostApiMonitorsTemplatesApplyBodyTemplatesItem,
    )


T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyBody")


@_attrs_define
class PostApiMonitorsTemplatesApplyBody:
    """
    Attributes:
        templates (list[PostApiMonitorsTemplatesApplyBodyTemplatesItem]):
        models (PostApiMonitorsTemplatesApplyBodyModels | Unset):
    """

    templates: list[PostApiMonitorsTemplatesApplyBodyTemplatesItem]
    models: PostApiMonitorsTemplatesApplyBodyModels | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        templates = []
        for templates_item_data in self.templates:
            templates_item = templates_item_data.to_dict()
            templates.append(templates_item)

        models: dict[str, Any] | Unset = UNSET
        if not isinstance(self.models, Unset):
            models = self.models.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "templates": templates,
            }
        )
        if models is not UNSET:
            field_dict["models"] = models

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_templates_apply_body_models import PostApiMonitorsTemplatesApplyBodyModels
        from ..models.post_api_monitors_templates_apply_body_templates_item import (
            PostApiMonitorsTemplatesApplyBodyTemplatesItem,
        )

        d = dict(src_dict)
        templates = []
        _templates = d.pop("templates")
        for templates_item_data in _templates:
            templates_item = PostApiMonitorsTemplatesApplyBodyTemplatesItem.from_dict(templates_item_data)

            templates.append(templates_item)

        _models = d.pop("models", UNSET)
        models: PostApiMonitorsTemplatesApplyBodyModels | Unset
        if isinstance(_models, Unset):
            models = UNSET
        else:
            models = PostApiMonitorsTemplatesApplyBodyModels.from_dict(_models)

        post_api_monitors_templates_apply_body = cls(
            templates=templates,
            models=models,
        )

        return post_api_monitors_templates_apply_body
