from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.span_input_output_type_4_value_type_0_type_3 import SpanInputOutputType4ValueType0Type3


T = TypeVar("T", bound="SpanInputOutputType4")


@_attrs_define
class SpanInputOutputType4:
    """
    Attributes:
        type_ (Literal['json']):
        value (bool | float | list[Any] | None | SpanInputOutputType4ValueType0Type3 | str):
    """

    type_: Literal["json"]
    value: bool | float | list[Any] | None | SpanInputOutputType4ValueType0Type3 | str
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.span_input_output_type_4_value_type_0_type_3 import SpanInputOutputType4ValueType0Type3

        type_ = self.type_

        value: bool | dict[str, Any] | float | list[Any] | None | str
        if isinstance(self.value, SpanInputOutputType4ValueType0Type3):
            value = self.value.to_dict()
        elif isinstance(self.value, list):
            value = self.value

        else:
            value = self.value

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
        from ..models.span_input_output_type_4_value_type_0_type_3 import SpanInputOutputType4ValueType0Type3

        d = dict(src_dict)
        type_ = cast(Literal["json"], d.pop("type"))
        if type_ != "json":
            raise ValueError(f"type must match const 'json', got '{type_}'")

        def _parse_value(data: object) -> bool | float | list[Any] | None | SpanInputOutputType4ValueType0Type3 | str:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                value_type_0_type_3 = SpanInputOutputType4ValueType0Type3.from_dict(data)

                return value_type_0_type_3
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, list):
                    raise TypeError()
                value_type_0_type_4 = cast(list[Any], data)

                return value_type_0_type_4
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(bool | float | list[Any] | None | SpanInputOutputType4ValueType0Type3 | str, data)

        value = _parse_value(d.pop("value"))

        span_input_output_type_4 = cls(
            type_=type_,
            value=value,
        )

        span_input_output_type_4.additional_properties = d
        return span_input_output_type_4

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
