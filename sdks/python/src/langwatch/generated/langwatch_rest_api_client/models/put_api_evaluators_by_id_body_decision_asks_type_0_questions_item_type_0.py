from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

T = TypeVar("T", bound="PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0")


@_attrs_define
class PutApiEvaluatorsByIdBodyDecisionAsksType0QuestionsItemType0:
    """
    Attributes:
        id (str):
        kind (Literal['boolean']):
        instructions (str):
    """

    id: str
    kind: Literal["boolean"]
    instructions: str
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        kind = self.kind

        instructions = self.instructions

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "id": id,
                "kind": kind,
                "instructions": instructions,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        id = d.pop("id")

        kind = cast(Literal["boolean"], d.pop("kind"))
        if kind != "boolean":
            raise ValueError(f"kind must match const 'boolean', got '{kind}'")

        instructions = d.pop("instructions")

        put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_0 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
        )

        put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_0.additional_properties = d
        return put_api_evaluators_by_id_body_decision_asks_type_0_questions_item_type_0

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
