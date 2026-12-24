from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem")


@_attrs_define
class GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem:
    """
    Attributes:
        name (str):
        description (str):  Default: ''.
    """

    name: str
    description: str = ""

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

        get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_questions_item_type_2_options_item = cls(
            name=name,
            description=description,
        )

        return get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_questions_item_type_2_options_item
