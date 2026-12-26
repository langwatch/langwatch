from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_1_range import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range,
    )


T = TypeVar("T", bound="PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1")


@_attrs_define
class PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1:
    """
    Attributes:
        id (str):
        kind (Literal['score']):
        instructions (str):
        range_ (PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range): The lowest
            and highest score: 2 to 10 whole levels, such as 1 to 5.
    """

    id: str
    kind: Literal["score"]
    instructions: str
    range_: PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        kind = self.kind

        instructions = self.instructions

        range_ = self.range_.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "kind": kind,
                "instructions": instructions,
                "range": range_,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_1_range import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range,
        )

        d = dict(src_dict)
        id = d.pop("id")

        kind = cast(Literal["score"], d.pop("kind"))
        if kind != "score":
            raise ValueError(f"kind must match const 'score', got '{kind}'")

        instructions = d.pop("instructions")

        range_ = PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range.from_dict(
            d.pop("range")
        )

        post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_1 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
            range_=range_,
        )

        return post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_1
