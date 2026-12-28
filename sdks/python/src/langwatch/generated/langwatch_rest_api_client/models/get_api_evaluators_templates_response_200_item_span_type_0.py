from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200ItemSpanType0")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200ItemSpanType0:
    """
    Attributes:
        kind (Literal['tool']):
        example (str):
    """

    kind: Literal["tool"]
    example: str

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        example = self.example

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "example": example,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["tool"], d.pop("kind"))
        if kind != "tool":
            raise ValueError(f"kind must match const 'tool', got '{kind}'")

        example = d.pop("example")

        get_api_evaluators_templates_response_200_item_span_type_0 = cls(
            kind=kind,
            example=example,
        )

        return get_api_evaluators_templates_response_200_item_span_type_0
