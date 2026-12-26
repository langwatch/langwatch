from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.span_input_output_type_3_value import SpanInputOutputType3Value


T = TypeVar("T", bound="SpanInputOutputType3")


@_attrs_define
class SpanInputOutputType3:
    """
    Attributes:
        type_ (Literal['evaluation_result']):
        value (SpanInputOutputType3Value):
    """

    type_: Literal["evaluation_result"]
    value: SpanInputOutputType3Value
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        type_ = self.type_

        value = self.value.to_dict()

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "type": type_,
                "value": value,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.span_input_output_type_3_value import SpanInputOutputType3Value

        d = dict(src_dict)
        type_ = cast(Literal["evaluation_result"], d.pop("type"))
        if type_ != "evaluation_result":
            raise ValueError(f"type must match const 'evaluation_result', got '{type_}'")

        value = SpanInputOutputType3Value.from_dict(d.pop("value"))

        span_input_output_type_3 = cls(
            type_=type_,
            value=value,
        )

        span_input_output_type_3.additional_properties = d
        return span_input_output_type_3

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
