from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1_range import (
        PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1Range,
    )


T = TypeVar("T", bound="PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1")


@_attrs_define
class PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1:
    """
    Attributes:
        id (str):
        kind (Literal['score']):
        instructions (str):
        range_ (PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1Range): The lowest and highest score: 2 to 10
            whole levels, such as 1 to 5.
    """

    id: str
    kind: Literal["score"]
    instructions: str
    range_: PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1Range
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        kind = self.kind

        instructions = self.instructions

        range_ = self.range_.to_dict()

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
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
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1_range import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1Range,
        )

        d = dict(src_dict)
        id = d.pop("id")

        kind = cast(Literal["score"], d.pop("kind"))
        if kind != "score":
            raise ValueError(f"kind must match const 'score', got '{kind}'")

        instructions = d.pop("instructions")

        range_ = PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType1Range.from_dict(d.pop("range"))

        put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
            range_=range_,
        )

        put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1.additional_properties = d
        return put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_1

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
