from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.span_input_output_type_1_value_item_tool_calls_type_0_item_function import (
        SpanInputOutputType1ValueItemToolCallsType0ItemFunction,
    )


T = TypeVar("T", bound="SpanInputOutputType1ValueItemToolCallsType0Item")


@_attrs_define
class SpanInputOutputType1ValueItemToolCallsType0Item:
    """
    Attributes:
        id (str):
        type_ (str):
        function (SpanInputOutputType1ValueItemToolCallsType0ItemFunction):
    """

    id: str
    type_: str
    function: SpanInputOutputType1ValueItemToolCallsType0ItemFunction
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        type_ = self.type_

        function = self.function.to_dict()

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "id": id,
                "type": type_,
                "function": function,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.span_input_output_type_1_value_item_tool_calls_type_0_item_function import (
            SpanInputOutputType1ValueItemToolCallsType0ItemFunction,
        )

        d = dict(src_dict)
        id = d.pop("id")

        type_ = d.pop("type")

        function = SpanInputOutputType1ValueItemToolCallsType0ItemFunction.from_dict(d.pop("function"))

        span_input_output_type_1_value_item_tool_calls_type_0_item = cls(
            id=id,
            type_=type_,
            function=function,
        )

        span_input_output_type_1_value_item_tool_calls_type_0_item.additional_properties = d
        return span_input_output_type_1_value_item_tool_calls_type_0_item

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
