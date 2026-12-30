from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_questions_item_type_2_options_item import (
        GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem,
    )


T = TypeVar("T", bound="GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2")


@_attrs_define
class GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2:
    """
    Attributes:
        id (str):
        kind (Literal['category']):
        instructions (str):
        options (list[GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem]):
    """

    id: str
    kind: Literal["category"]
    instructions: str
    options: list[GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem]

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        kind = self.kind

        instructions = self.instructions

        options = []
        for options_item_data in self.options:
            options_item = options_item_data.to_dict()
            options.append(options_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "kind": kind,
                "instructions": instructions,
                "options": options,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_questions_item_type_2_options_item import (
            GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        kind = cast(Literal["category"], d.pop("kind"))
        if kind != "category":
            raise ValueError(f"kind must match const 'category', got '{kind}'")

        instructions = d.pop("instructions")

        options = []
        _options = d.pop("options")
        for options_item_data in _options:
            options_item = (
                GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0QuestionsItemType2OptionsItem.from_dict(
                    options_item_data
                )
            )

            options.append(options_item)

        get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_questions_item_type_2 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
            options=options,
        )

        return get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_questions_item_type_2
