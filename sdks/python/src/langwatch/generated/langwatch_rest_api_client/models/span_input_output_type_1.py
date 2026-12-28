from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.span_input_output_type_1_value_item import SpanInputOutputType1ValueItem


T = TypeVar("T", bound="SpanInputOutputType1")


@_attrs_define
class SpanInputOutputType1:
    """
    Attributes:
        type_ (Literal['chat_messages']):
        value (list[SpanInputOutputType1ValueItem]):
    """

    type_: Literal["chat_messages"]
    value: list[SpanInputOutputType1ValueItem]
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        type_ = self.type_

        value = []
        for value_item_data in self.value:
            value_item = value_item_data.to_dict()
            value.append(value_item)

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
        from ..models.span_input_output_type_1_value_item import SpanInputOutputType1ValueItem

        d = dict(src_dict)
        type_ = cast(Literal["chat_messages"], d.pop("type"))
        if type_ != "chat_messages":
            raise ValueError(f"type must match const 'chat_messages', got '{type_}'")

        value = []
        _value = d.pop("value")
        for value_item_data in _value:
            value_item = SpanInputOutputType1ValueItem.from_dict(value_item_data)

            value.append(value_item)

        span_input_output_type_1 = cls(
            type_=type_,
            value=value,
        )

        span_input_output_type_1.additional_properties = d
        return span_input_output_type_1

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
