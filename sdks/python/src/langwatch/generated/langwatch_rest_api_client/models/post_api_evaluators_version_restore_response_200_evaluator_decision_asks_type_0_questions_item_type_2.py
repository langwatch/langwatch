from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_2_options_item import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2OptionsItem,
    )


T = TypeVar("T", bound="PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2")


@_attrs_define
class PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2:
    """
    Attributes:
        id (str):
        kind (Literal['category']):
        instructions (str):
        options
            (list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2OptionsItem]):
    """

    id: str
    kind: Literal["category"]
    instructions: str
    options: list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2OptionsItem]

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
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_2_options_item import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2OptionsItem,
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
            options_item = PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType2OptionsItem.from_dict(
                options_item_data
            )

            options.append(options_item)

        post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_2 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
            options=options,
        )

        return post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_2
