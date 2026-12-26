from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_0 import (
        PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0,
    )
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1 import (
        PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1,
    )
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_2 import (
        PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2,
    )
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_reasons import (
        PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons,
    )


T = TypeVar("T", bound="PutApiEvaluatorsByIdBodyDecisionAsksType0")


@_attrs_define
class PutApiEvaluatorsByIdBodyDecisionAsksType0:
    """
    Attributes:
        questions (list[PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0 |
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1 |
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2] | Unset):
        reasons (PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons | Unset):
    """

    questions: (
        list[
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0
            | PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1
            | PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2
        ]
        | Unset
    ) = UNSET
    reasons: PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_0 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0,
        )
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1,
        )

        questions: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.questions, Unset):
            questions = []
            for questions_item_data in self.questions:
                questions_item: dict[str, Any]
                if isinstance(questions_item_data, PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0):
                    questions_item = questions_item_data.to_dict()
                elif isinstance(questions_item_data, PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1):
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
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_0 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0,
        )
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1,
        )
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_2 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2,
        )
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_reasons import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons,
        )

        d = dict(src_dict)
        _questions = d.pop("questions", UNSET)
        questions: (
            list[
                PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0
                | PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1
                | PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2
            ]
            | Unset
        ) = UNSET
        if _questions is not UNSET:
            questions = []
            for questions_item_data in _questions:

                def _parse_questions_item(
                    data: object,
                ) -> (
                    PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0
                    | PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1
                    | PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2
                ):
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        questions_item_type_0 = PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0.from_dict(
                            data
                        )

                        return questions_item_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        questions_item_type_1 = PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1.from_dict(
                            data
                        )

                        return questions_item_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, dict):
                        raise TypeError()
                    questions_item_type_2 = PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType2.from_dict(data)

                    return questions_item_type_2

                questions_item = _parse_questions_item(questions_item_data)

                questions.append(questions_item)

        _reasons = d.pop("reasons", UNSET)
        reasons: PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons | Unset
        if isinstance(_reasons, Unset):
            reasons = UNSET
        else:
            reasons = PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons.from_dict(_reasons)

        put_api_evaluators_by_id_body_decision_asks_type_0 = cls(
            questions=questions,
            reasons=reasons,
        )

        put_api_evaluators_by_id_body_decision_asks_type_0.additional_properties = d
        return put_api_evaluators_by_id_body_decision_asks_type_0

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
