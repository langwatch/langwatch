from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem:
    """
    Attributes:
        name (str):
        description (str):
    """

    name: str
    description: str

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        description = self.description

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
                "description": description,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        name = d.pop("name")

        description = d.pop("description")

        get_api_evaluators_templates_response_200_item_judge_type_0_categories_item = cls(
            name=name,
            description=description,
        )

        return get_api_evaluators_templates_response_200_item_judge_type_0_categories_item
