from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType0")


@_attrs_define
class PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0QuestionsItemType0:
    """
    Attributes:
        id (str):
        kind (Literal['boolean']):
        instructions (str):
    """

    id: str
    kind: Literal["boolean"]
    instructions: str

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        kind = self.kind

        instructions = self.instructions

        field_dict: dict[str, Any] = {}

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

        post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_0 = cls(
            id=id,
            kind=kind,
            instructions=instructions,
        )

        return post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0_questions_item_type_0
