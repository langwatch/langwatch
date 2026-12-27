from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range")


@_attrs_define
class PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType1Range:
    """The lowest and highest score: 2 to 10 whole levels, such as 1 to 5.

    Attributes:
        min_ (int):
        max_ (int):
    """

    min_: int
    max_: int

    def to_dict(self) -> dict[str, Any]:
        min_ = self.min_

        max_ = self.max_

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "min": min_,
                "max": max_,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        min_ = d.pop("min")

        max_ = d.pop("max")

        post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_1_range = (
            cls(
                min_=min_,
                max_=max_,
            )
        )

        return (
            post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_1_range
        )
