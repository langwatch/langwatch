from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0:
    """
    Attributes:
        kind (Literal['boolean']):
        instructions (str):
        id (str | Unset):
    """

    kind: Literal["boolean"]
    instructions: str
    id: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        instructions = self.instructions

        id = self.id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "instructions": instructions,
            }
        )
        if id is not UNSET:
            field_dict["id"] = id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["boolean"], d.pop("kind"))
        if kind != "boolean":
            raise ValueError(f"kind must match const 'boolean', got '{kind}'")

        instructions = d.pop("instructions")

        id = d.pop("id", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_0 = cls(
            kind=kind,
            instructions=instructions,
            id=id,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_0
