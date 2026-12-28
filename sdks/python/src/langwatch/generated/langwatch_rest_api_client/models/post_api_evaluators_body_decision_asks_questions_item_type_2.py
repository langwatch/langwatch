from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.post_api_evaluators_body_decision_asks_questions_item_type_2_options_item import (
        PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2OptionsItem,
    )


T = TypeVar("T", bound="PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2")


@_attrs_define
class PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2:
    """
    Attributes:
        id (str):
        kind (Literal['category']):
        instructions (str):
        options (list[PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2OptionsItem]):
    """

    id: str
    kind: Literal["category"]
    instructions: str
    options: list[PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2OptionsItem]
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        kind = self.kind

        instructions = self.instructions

        options = []
        for options_item_data in self.options:
            options_item = options_item_data.to_dict()
            options.append(options_item)

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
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
        from ..models.post_api_evaluators_body_decision_asks_questions_item_type_2_options_item import (
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2OptionsItem,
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
            options_item = PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2OptionsItem.from_dict(options_item_data)

            options.append(options_item)

        post_api_evaluators_body_decision_asks_questions_item_type_2 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
            options=options,
        )

        post_api_evaluators_body_decision_asks_questions_item_type_2.additional_properties = d
        return post_api_evaluators_body_decision_asks_questions_item_type_2

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
