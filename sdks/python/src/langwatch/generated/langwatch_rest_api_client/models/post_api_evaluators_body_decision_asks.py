from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_evaluators_body_decision_asks_questions_item_type_0 import (
        PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0,
    )
    from ..models.post_api_evaluators_body_decision_asks_questions_item_type_1 import (
        PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1,
    )
    from ..models.post_api_evaluators_body_decision_asks_questions_item_type_2 import (
        PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2,
    )
    from ..models.post_api_evaluators_body_decision_asks_reasons import PostApiEvaluatorsBodyDecisionAsksReasons


T = TypeVar("T", bound="PostApiEvaluatorsBodyDecisionAsks")


@_attrs_define
class PostApiEvaluatorsBodyDecisionAsks:
    """Up to four extra yes/no questions and up to twelve reason codes a judge on a decision model answers next to its
    verdict. Refused for any other evaluator.

        Attributes:
            questions (list[PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0 |
                PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1 | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2] |
                Unset):
            reasons (PostApiEvaluatorsBodyDecisionAsksReasons | Unset):
    """

    questions: (
        list[
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0
            | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1
            | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2
        ]
        | Unset
    ) = UNSET
    reasons: PostApiEvaluatorsBodyDecisionAsksReasons | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_evaluators_body_decision_asks_questions_item_type_0 import (
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0,
        )
        from ..models.post_api_evaluators_body_decision_asks_questions_item_type_1 import (
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1,
        )

        questions: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.questions, Unset):
            questions = []
            for questions_item_data in self.questions:
                questions_item: dict[str, Any]
                if isinstance(questions_item_data, PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0):
                    questions_item = questions_item_data.to_dict()
                elif isinstance(questions_item_data, PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1):
                    questions_item = questions_item_data.to_dict()
                else:
                    questions_item = questions_item_data.to_dict()

                questions.append(questions_item)

        reasons: dict[str, Any] | Unset = UNSET
        if not isinstance(self.reasons, Unset):
            reasons = self.reasons.to_dict()

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update({})
        if questions is not UNSET:
            field_dict["questions"] = questions
        if reasons is not UNSET:
            field_dict["reasons"] = reasons

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluators_body_decision_asks_questions_item_type_0 import (
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0,
        )
        from ..models.post_api_evaluators_body_decision_asks_questions_item_type_1 import (
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1,
        )
        from ..models.post_api_evaluators_body_decision_asks_questions_item_type_2 import (
            PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2,
        )
        from ..models.post_api_evaluators_body_decision_asks_reasons import PostApiEvaluatorsBodyDecisionAsksReasons

        d = dict(src_dict)
        _questions = d.pop("questions", UNSET)
        questions: (
            list[
                PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0
                | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1
                | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2
            ]
            | Unset
        ) = UNSET
        if _questions is not UNSET:
            questions = []
            for questions_item_data in _questions:

                def _parse_questions_item(
                    data: object,
                ) -> (
                    PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0
                    | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1
                    | PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2
                ):
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        questions_item_type_0 = PostApiEvaluatorsBodyDecisionAsksQuestionsItemType0.from_dict(data)

                        return questions_item_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        questions_item_type_1 = PostApiEvaluatorsBodyDecisionAsksQuestionsItemType1.from_dict(data)

                        return questions_item_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, dict):
                        raise TypeError()
                    questions_item_type_2 = PostApiEvaluatorsBodyDecisionAsksQuestionsItemType2.from_dict(data)

                    return questions_item_type_2

                questions_item = _parse_questions_item(questions_item_data)

                questions.append(questions_item)

        _reasons = d.pop("reasons", UNSET)
        reasons: PostApiEvaluatorsBodyDecisionAsksReasons | Unset
        if isinstance(_reasons, Unset):
            reasons = UNSET
        else:
            reasons = PostApiEvaluatorsBodyDecisionAsksReasons.from_dict(_reasons)

        post_api_evaluators_body_decision_asks = cls(
            questions=questions,
            reasons=reasons,
        )

        post_api_evaluators_body_decision_asks.additional_properties = d
        return post_api_evaluators_body_decision_asks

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
