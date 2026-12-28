from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_0 import (
        PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0,
    )
    from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_1 import (
        PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1,
    )
    from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_2 import (
        PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2,
    )
    from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_reasons import (
        PutApiEvaluatorsByIdResponse200DecisionAsksType0Reasons,
    )


T = TypeVar("T", bound="PutApiEvaluatorsByIdResponse200DecisionAsksType0")


@_attrs_define
class PutApiEvaluatorsByIdResponse200DecisionAsksType0:
    """
    Attributes:
        questions (list[PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0 |
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1 |
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2] | Unset):
        reasons (PutApiEvaluatorsByIdResponse200DecisionAsksType0Reasons | Unset):
    """

    questions: (
        list[
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0
            | PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1
            | PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2
        ]
        | Unset
    ) = UNSET
    reasons: PutApiEvaluatorsByIdResponse200DecisionAsksType0Reasons | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_0 import (
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0,
        )
        from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_1 import (
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1,
        )

        questions: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.questions, Unset):
            questions = []
            for questions_item_data in self.questions:
                questions_item: dict[str, Any]
                if isinstance(questions_item_data, PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0):
                    questions_item = questions_item_data.to_dict()
                elif isinstance(
                    questions_item_data, PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1
                ):
                    questions_item = questions_item_data.to_dict()
                else:
                    questions_item = questions_item_data.to_dict()

                questions.append(questions_item)

        reasons: dict[str, Any] | Unset = UNSET
        if not isinstance(self.reasons, Unset):
            reasons = self.reasons.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if questions is not UNSET:
            field_dict["questions"] = questions
        if reasons is not UNSET:
            field_dict["reasons"] = reasons

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_0 import (
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0,
        )
        from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_1 import (
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1,
        )
        from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_questions_item_type_2 import (
            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2,
        )
        from ..models.put_api_evaluators_by_id_response_200_decision_asks_type_0_reasons import (
            PutApiEvaluatorsByIdResponse200DecisionAsksType0Reasons,
        )

        d = dict(src_dict)
        _questions = d.pop("questions", UNSET)
        questions: (
            list[
                PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0
                | PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1
                | PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2
            ]
            | Unset
        ) = UNSET
        if _questions is not UNSET:
            questions = []
            for questions_item_data in _questions:

                def _parse_questions_item(
                    data: object,
                ) -> (
                    PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0
                    | PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1
                    | PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2
                ):
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        questions_item_type_0 = (
                            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType0.from_dict(data)
                        )

                        return questions_item_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        questions_item_type_1 = (
                            PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType1.from_dict(data)
                        )

                        return questions_item_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, dict):
                        raise TypeError()
                    questions_item_type_2 = (
                        PutApiEvaluatorsByIdResponse200DecisionAsksType0QuestionsItemType2.from_dict(data)
                    )

                    return questions_item_type_2

                questions_item = _parse_questions_item(questions_item_data)

                questions.append(questions_item)

        _reasons = d.pop("reasons", UNSET)
        reasons: PutApiEvaluatorsByIdResponse200DecisionAsksType0Reasons | Unset
        if isinstance(_reasons, Unset):
            reasons = UNSET
        else:
            reasons = PutApiEvaluatorsByIdResponse200DecisionAsksType0Reasons.from_dict(_reasons)

        put_api_evaluators_by_id_response_200_decision_asks_type_0 = cls(
            questions=questions,
            reasons=reasons,
        )

        return put_api_evaluators_by_id_response_200_decision_asks_type_0
