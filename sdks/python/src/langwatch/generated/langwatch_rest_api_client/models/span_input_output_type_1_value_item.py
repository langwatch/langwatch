from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_0 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType0,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_1 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType1,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_2 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType2,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_3 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType3,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_4 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType4,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_5 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType5,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_6 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType6,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_7 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType7,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_8 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType8,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_9 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType9,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_10 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType10,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_11 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType11,
    )
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_12 import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType12,
    )
    from ..models.span_input_output_type_1_value_item_function_call_type_0 import (
        SpanInputOutputType1ValueItemFunctionCallType0,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_0 import (
        SpanInputOutputType1ValueItemPartsItemType0,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_1 import (
        SpanInputOutputType1ValueItemPartsItemType1,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_2 import (
        SpanInputOutputType1ValueItemPartsItemType2,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_3 import (
        SpanInputOutputType1ValueItemPartsItemType3,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_4 import (
        SpanInputOutputType1ValueItemPartsItemType4,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_5 import (
        SpanInputOutputType1ValueItemPartsItemType5,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_6 import (
        SpanInputOutputType1ValueItemPartsItemType6,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_7 import (
        SpanInputOutputType1ValueItemPartsItemType7,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_8 import (
        SpanInputOutputType1ValueItemPartsItemType8,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_9 import (
        SpanInputOutputType1ValueItemPartsItemType9,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_10 import (
        SpanInputOutputType1ValueItemPartsItemType10,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_11 import (
        SpanInputOutputType1ValueItemPartsItemType11,
    )
    from ..models.span_input_output_type_1_value_item_parts_item_type_12 import (
        SpanInputOutputType1ValueItemPartsItemType12,
    )
    from ..models.span_input_output_type_1_value_item_tool_calls_type_0_item import (
        SpanInputOutputType1ValueItemToolCallsType0Item,
    )


T = TypeVar("T", bound="SpanInputOutputType1ValueItem")


@_attrs_define
class SpanInputOutputType1ValueItem:
    """
    Attributes:
        role (Literal['assistant'] | Literal['developer'] | Literal['function'] | Literal['system'] | Literal['tool'] |
            Literal['unknown'] | Literal['user'] | Unset):
        content (list[SpanInputOutputType1ValueItemContentType0Type1ItemType0 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType1 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType10 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType11 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType12 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType2 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType3 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType4 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType5 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType6 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType7 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType8 |
            SpanInputOutputType1ValueItemContentType0Type1ItemType9] | None | str | Unset):
        parts (list[SpanInputOutputType1ValueItemPartsItemType0 | SpanInputOutputType1ValueItemPartsItemType1 |
            SpanInputOutputType1ValueItemPartsItemType10 | SpanInputOutputType1ValueItemPartsItemType11 |
            SpanInputOutputType1ValueItemPartsItemType12 | SpanInputOutputType1ValueItemPartsItemType2 |
            SpanInputOutputType1ValueItemPartsItemType3 | SpanInputOutputType1ValueItemPartsItemType4 |
            SpanInputOutputType1ValueItemPartsItemType5 | SpanInputOutputType1ValueItemPartsItemType6 |
            SpanInputOutputType1ValueItemPartsItemType7 | SpanInputOutputType1ValueItemPartsItemType8 |
            SpanInputOutputType1ValueItemPartsItemType9] | Unset):
        function_call (None | SpanInputOutputType1ValueItemFunctionCallType0 | Unset):
        tool_calls (list[SpanInputOutputType1ValueItemToolCallsType0Item] | None | Unset):
        tool_call_id (None | str | Unset):
        name (None | str | Unset):
        reasoning_content (None | str | Unset):
    """

    role: (
        Literal["assistant"]
        | Literal["developer"]
        | Literal["function"]
        | Literal["system"]
        | Literal["tool"]
        | Literal["unknown"]
        | Literal["user"]
        | Unset
    ) = UNSET
    content: (
        list[
            SpanInputOutputType1ValueItemContentType0Type1ItemType0
            | SpanInputOutputType1ValueItemContentType0Type1ItemType1
            | SpanInputOutputType1ValueItemContentType0Type1ItemType10
            | SpanInputOutputType1ValueItemContentType0Type1ItemType11
            | SpanInputOutputType1ValueItemContentType0Type1ItemType12
            | SpanInputOutputType1ValueItemContentType0Type1ItemType2
            | SpanInputOutputType1ValueItemContentType0Type1ItemType3
            | SpanInputOutputType1ValueItemContentType0Type1ItemType4
            | SpanInputOutputType1ValueItemContentType0Type1ItemType5
            | SpanInputOutputType1ValueItemContentType0Type1ItemType6
            | SpanInputOutputType1ValueItemContentType0Type1ItemType7
            | SpanInputOutputType1ValueItemContentType0Type1ItemType8
            | SpanInputOutputType1ValueItemContentType0Type1ItemType9
        ]
        | None
        | str
        | Unset
    ) = UNSET
    parts: (
        list[
            SpanInputOutputType1ValueItemPartsItemType0
            | SpanInputOutputType1ValueItemPartsItemType1
            | SpanInputOutputType1ValueItemPartsItemType10
            | SpanInputOutputType1ValueItemPartsItemType11
            | SpanInputOutputType1ValueItemPartsItemType12
            | SpanInputOutputType1ValueItemPartsItemType2
            | SpanInputOutputType1ValueItemPartsItemType3
            | SpanInputOutputType1ValueItemPartsItemType4
            | SpanInputOutputType1ValueItemPartsItemType5
            | SpanInputOutputType1ValueItemPartsItemType6
            | SpanInputOutputType1ValueItemPartsItemType7
            | SpanInputOutputType1ValueItemPartsItemType8
            | SpanInputOutputType1ValueItemPartsItemType9
        ]
        | Unset
    ) = UNSET
    function_call: None | SpanInputOutputType1ValueItemFunctionCallType0 | Unset = UNSET
    tool_calls: list[SpanInputOutputType1ValueItemToolCallsType0Item] | None | Unset = UNSET
    tool_call_id: None | str | Unset = UNSET
    name: None | str | Unset = UNSET
    reasoning_content: None | str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_0 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType0,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_1 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType1,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_2 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType2,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_3 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType3,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_4 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType4,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_5 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType5,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_6 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType6,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_7 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType7,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_8 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType8,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_9 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType9,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_10 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType10,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_11 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType11,
        )
        from ..models.span_input_output_type_1_value_item_function_call_type_0 import (
            SpanInputOutputType1ValueItemFunctionCallType0,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_0 import (
            SpanInputOutputType1ValueItemPartsItemType0,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_1 import (
            SpanInputOutputType1ValueItemPartsItemType1,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_2 import (
            SpanInputOutputType1ValueItemPartsItemType2,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_3 import (
            SpanInputOutputType1ValueItemPartsItemType3,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_4 import (
            SpanInputOutputType1ValueItemPartsItemType4,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_5 import (
            SpanInputOutputType1ValueItemPartsItemType5,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_6 import (
            SpanInputOutputType1ValueItemPartsItemType6,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_7 import (
            SpanInputOutputType1ValueItemPartsItemType7,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_8 import (
            SpanInputOutputType1ValueItemPartsItemType8,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_9 import (
            SpanInputOutputType1ValueItemPartsItemType9,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_10 import (
            SpanInputOutputType1ValueItemPartsItemType10,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_11 import (
            SpanInputOutputType1ValueItemPartsItemType11,
        )

        role: (
            Literal["assistant"]
            | Literal["developer"]
            | Literal["function"]
            | Literal["system"]
            | Literal["tool"]
            | Literal["unknown"]
            | Literal["user"]
            | Unset
        )
        if isinstance(self.role, Unset):
            role = UNSET
        else:
            role = self.role

        content: list[dict[str, Any]] | None | str | Unset
        if isinstance(self.content, Unset):
            content = UNSET
        elif isinstance(self.content, list):
            content = []
            for content_type_0_type_1_item_data in self.content:
                content_type_0_type_1_item: dict[str, Any]
                if isinstance(content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType0):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType1
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType2
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType3
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType4
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType5
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType6
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType7
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType8
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType9
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType10
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                elif isinstance(
                    content_type_0_type_1_item_data, SpanInputOutputType1ValueItemContentType0Type1ItemType11
                ):
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()
                else:
                    content_type_0_type_1_item = content_type_0_type_1_item_data.to_dict()

                content.append(content_type_0_type_1_item)

        else:
            content = self.content

        parts: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.parts, Unset):
            parts = []
            for parts_item_data in self.parts:
                parts_item: dict[str, Any]
                if isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType0):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType1):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType2):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType3):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType4):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType5):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType6):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType7):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType8):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType9):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType10):
                    parts_item = parts_item_data.to_dict()
                elif isinstance(parts_item_data, SpanInputOutputType1ValueItemPartsItemType11):
                    parts_item = parts_item_data.to_dict()
                else:
                    parts_item = parts_item_data.to_dict()

                parts.append(parts_item)

        function_call: dict[str, Any] | None | Unset
        if isinstance(self.function_call, Unset):
            function_call = UNSET
        elif isinstance(self.function_call, SpanInputOutputType1ValueItemFunctionCallType0):
            function_call = self.function_call.to_dict()
        else:
            function_call = self.function_call

        tool_calls: list[dict[str, Any]] | None | Unset
        if isinstance(self.tool_calls, Unset):
            tool_calls = UNSET
        elif isinstance(self.tool_calls, list):
            tool_calls = []
            for tool_calls_type_0_item_data in self.tool_calls:
                tool_calls_type_0_item = tool_calls_type_0_item_data.to_dict()
                tool_calls.append(tool_calls_type_0_item)

        else:
            tool_calls = self.tool_calls

        tool_call_id: None | str | Unset
        if isinstance(self.tool_call_id, Unset):
            tool_call_id = UNSET
        else:
            tool_call_id = self.tool_call_id

        name: None | str | Unset
        if isinstance(self.name, Unset):
            name = UNSET
        else:
            name = self.name

        reasoning_content: None | str | Unset
        if isinstance(self.reasoning_content, Unset):
            reasoning_content = UNSET
        else:
            reasoning_content = self.reasoning_content

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update({})
        if role is not UNSET:
            field_dict["role"] = role
        if content is not UNSET:
            field_dict["content"] = content
        if parts is not UNSET:
            field_dict["parts"] = parts
        if function_call is not UNSET:
            field_dict["function_call"] = function_call
        if tool_calls is not UNSET:
            field_dict["tool_calls"] = tool_calls
        if tool_call_id is not UNSET:
            field_dict["tool_call_id"] = tool_call_id
        if name is not UNSET:
            field_dict["name"] = name
        if reasoning_content is not UNSET:
            field_dict["reasoning_content"] = reasoning_content

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_0 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType0,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_1 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType1,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_2 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType2,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_3 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType3,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_4 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType4,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_5 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType5,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_6 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType6,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_7 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType7,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_8 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType8,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_9 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType9,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_10 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType10,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_11 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType11,
        )
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_12 import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType12,
        )
        from ..models.span_input_output_type_1_value_item_function_call_type_0 import (
            SpanInputOutputType1ValueItemFunctionCallType0,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_0 import (
            SpanInputOutputType1ValueItemPartsItemType0,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_1 import (
            SpanInputOutputType1ValueItemPartsItemType1,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_2 import (
            SpanInputOutputType1ValueItemPartsItemType2,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_3 import (
            SpanInputOutputType1ValueItemPartsItemType3,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_4 import (
            SpanInputOutputType1ValueItemPartsItemType4,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_5 import (
            SpanInputOutputType1ValueItemPartsItemType5,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_6 import (
            SpanInputOutputType1ValueItemPartsItemType6,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_7 import (
            SpanInputOutputType1ValueItemPartsItemType7,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_8 import (
            SpanInputOutputType1ValueItemPartsItemType8,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_9 import (
            SpanInputOutputType1ValueItemPartsItemType9,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_10 import (
            SpanInputOutputType1ValueItemPartsItemType10,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_11 import (
            SpanInputOutputType1ValueItemPartsItemType11,
        )
        from ..models.span_input_output_type_1_value_item_parts_item_type_12 import (
            SpanInputOutputType1ValueItemPartsItemType12,
        )
        from ..models.span_input_output_type_1_value_item_tool_calls_type_0_item import (
            SpanInputOutputType1ValueItemToolCallsType0Item,
        )

        d = dict(src_dict)

        def _parse_role(
            data: object,
        ) -> (
            Literal["assistant"]
            | Literal["developer"]
            | Literal["function"]
            | Literal["system"]
            | Literal["tool"]
            | Literal["unknown"]
            | Literal["user"]
            | Unset
        ):
            if isinstance(data, Unset):
                return data
            if data in (
                "system",
                "developer",
                "user",
                "assistant",
                "function",
                "tool",
                "unknown",
            ):
                return cast(
                    Literal["assistant"]
                    | Literal["developer"]
                    | Literal["function"]
                    | Literal["system"]
                    | Literal["tool"]
                    | Literal["unknown"]
                    | Literal["user"]
                    | Unset,
                    data,
                )
            raise ValueError(
                f"role must be one of 'system', 'developer', 'user', 'assistant', 'function', 'tool', 'unknown', got '{data}'"
            )

        role = _parse_role(d.pop("role", UNSET))

        def _parse_content(
            data: object,
        ) -> (
            list[
                SpanInputOutputType1ValueItemContentType0Type1ItemType0
                | SpanInputOutputType1ValueItemContentType0Type1ItemType1
                | SpanInputOutputType1ValueItemContentType0Type1ItemType10
                | SpanInputOutputType1ValueItemContentType0Type1ItemType11
                | SpanInputOutputType1ValueItemContentType0Type1ItemType12
                | SpanInputOutputType1ValueItemContentType0Type1ItemType2
                | SpanInputOutputType1ValueItemContentType0Type1ItemType3
                | SpanInputOutputType1ValueItemContentType0Type1ItemType4
                | SpanInputOutputType1ValueItemContentType0Type1ItemType5
                | SpanInputOutputType1ValueItemContentType0Type1ItemType6
                | SpanInputOutputType1ValueItemContentType0Type1ItemType7
                | SpanInputOutputType1ValueItemContentType0Type1ItemType8
                | SpanInputOutputType1ValueItemContentType0Type1ItemType9
            ]
            | None
            | str
            | Unset
        ):
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, list):
                    raise TypeError()
                content_type_0_type_1 = []
                _content_type_0_type_1 = data
                for content_type_0_type_1_item_data in _content_type_0_type_1:

                    def _parse_content_type_0_type_1_item(
                        data: object,
                    ) -> (
                        SpanInputOutputType1ValueItemContentType0Type1ItemType0
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType1
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType10
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType11
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType12
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType2
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType3
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType4
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType5
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType6
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType7
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType8
                        | SpanInputOutputType1ValueItemContentType0Type1ItemType9
                    ):
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_0 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType0.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_0
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_1 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType1.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_1
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_2 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType2.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_2
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_3 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType3.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_3
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_4 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType4.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_4
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_5 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType5.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_5
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_6 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType6.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_6
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_7 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType7.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_7
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_8 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType8.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_8
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_9 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType9.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_9
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_10 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType10.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_10
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        try:
                            if not isinstance(data, dict):
                                raise TypeError()
                            content_type_0_type_1_item_type_11 = (
                                SpanInputOutputType1ValueItemContentType0Type1ItemType11.from_dict(data)
                            )

                            return content_type_0_type_1_item_type_11
                        except (TypeError, ValueError, AttributeError, KeyError):
                            pass
                        if not isinstance(data, dict):
                            raise TypeError()
                        content_type_0_type_1_item_type_12 = (
                            SpanInputOutputType1ValueItemContentType0Type1ItemType12.from_dict(data)
                        )

                        return content_type_0_type_1_item_type_12

                    content_type_0_type_1_item = _parse_content_type_0_type_1_item(content_type_0_type_1_item_data)

                    content_type_0_type_1.append(content_type_0_type_1_item)

                return content_type_0_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(
                list[
                    SpanInputOutputType1ValueItemContentType0Type1ItemType0
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType1
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType10
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType11
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType12
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType2
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType3
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType4
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType5
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType6
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType7
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType8
                    | SpanInputOutputType1ValueItemContentType0Type1ItemType9
                ]
                | None
                | str
                | Unset,
                data,
            )

        content = _parse_content(d.pop("content", UNSET))

        _parts = d.pop("parts", UNSET)
        parts: (
            list[
                SpanInputOutputType1ValueItemPartsItemType0
                | SpanInputOutputType1ValueItemPartsItemType1
                | SpanInputOutputType1ValueItemPartsItemType10
                | SpanInputOutputType1ValueItemPartsItemType11
                | SpanInputOutputType1ValueItemPartsItemType12
                | SpanInputOutputType1ValueItemPartsItemType2
                | SpanInputOutputType1ValueItemPartsItemType3
                | SpanInputOutputType1ValueItemPartsItemType4
                | SpanInputOutputType1ValueItemPartsItemType5
                | SpanInputOutputType1ValueItemPartsItemType6
                | SpanInputOutputType1ValueItemPartsItemType7
                | SpanInputOutputType1ValueItemPartsItemType8
                | SpanInputOutputType1ValueItemPartsItemType9
            ]
            | Unset
        ) = UNSET
        if _parts is not UNSET:
            parts = []
            for parts_item_data in _parts:

                def _parse_parts_item(
                    data: object,
                ) -> (
                    SpanInputOutputType1ValueItemPartsItemType0
                    | SpanInputOutputType1ValueItemPartsItemType1
                    | SpanInputOutputType1ValueItemPartsItemType10
                    | SpanInputOutputType1ValueItemPartsItemType11
                    | SpanInputOutputType1ValueItemPartsItemType12
                    | SpanInputOutputType1ValueItemPartsItemType2
                    | SpanInputOutputType1ValueItemPartsItemType3
                    | SpanInputOutputType1ValueItemPartsItemType4
                    | SpanInputOutputType1ValueItemPartsItemType5
                    | SpanInputOutputType1ValueItemPartsItemType6
                    | SpanInputOutputType1ValueItemPartsItemType7
                    | SpanInputOutputType1ValueItemPartsItemType8
                    | SpanInputOutputType1ValueItemPartsItemType9
                ):
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_0 = SpanInputOutputType1ValueItemPartsItemType0.from_dict(data)

                        return parts_item_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_1 = SpanInputOutputType1ValueItemPartsItemType1.from_dict(data)

                        return parts_item_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_2 = SpanInputOutputType1ValueItemPartsItemType2.from_dict(data)

                        return parts_item_type_2
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_3 = SpanInputOutputType1ValueItemPartsItemType3.from_dict(data)

                        return parts_item_type_3
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_4 = SpanInputOutputType1ValueItemPartsItemType4.from_dict(data)

                        return parts_item_type_4
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_5 = SpanInputOutputType1ValueItemPartsItemType5.from_dict(data)

                        return parts_item_type_5
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_6 = SpanInputOutputType1ValueItemPartsItemType6.from_dict(data)

                        return parts_item_type_6
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_7 = SpanInputOutputType1ValueItemPartsItemType7.from_dict(data)

                        return parts_item_type_7
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_8 = SpanInputOutputType1ValueItemPartsItemType8.from_dict(data)

                        return parts_item_type_8
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_9 = SpanInputOutputType1ValueItemPartsItemType9.from_dict(data)

                        return parts_item_type_9
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_10 = SpanInputOutputType1ValueItemPartsItemType10.from_dict(data)

                        return parts_item_type_10
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        parts_item_type_11 = SpanInputOutputType1ValueItemPartsItemType11.from_dict(data)

                        return parts_item_type_11
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, dict):
                        raise TypeError()
                    parts_item_type_12 = SpanInputOutputType1ValueItemPartsItemType12.from_dict(data)

                    return parts_item_type_12

                parts_item = _parse_parts_item(parts_item_data)

                parts.append(parts_item)

        def _parse_function_call(data: object) -> None | SpanInputOutputType1ValueItemFunctionCallType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                function_call_type_0 = SpanInputOutputType1ValueItemFunctionCallType0.from_dict(data)

                return function_call_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | SpanInputOutputType1ValueItemFunctionCallType0 | Unset, data)

        function_call = _parse_function_call(d.pop("function_call", UNSET))

        def _parse_tool_calls(data: object) -> list[SpanInputOutputType1ValueItemToolCallsType0Item] | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, list):
                    raise TypeError()
                tool_calls_type_0 = []
                _tool_calls_type_0 = data
                for tool_calls_type_0_item_data in _tool_calls_type_0:
                    tool_calls_type_0_item = SpanInputOutputType1ValueItemToolCallsType0Item.from_dict(
                        tool_calls_type_0_item_data
                    )

                    tool_calls_type_0.append(tool_calls_type_0_item)

                return tool_calls_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(list[SpanInputOutputType1ValueItemToolCallsType0Item] | None | Unset, data)

        tool_calls = _parse_tool_calls(d.pop("tool_calls", UNSET))

        def _parse_tool_call_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        tool_call_id = _parse_tool_call_id(d.pop("tool_call_id", UNSET))

        def _parse_name(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        name = _parse_name(d.pop("name", UNSET))

        def _parse_reasoning_content(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        reasoning_content = _parse_reasoning_content(d.pop("reasoning_content", UNSET))

        span_input_output_type_1_value_item = cls(
            role=role,
            content=content,
            parts=parts,
            function_call=function_call,
            tool_calls=tool_calls,
            tool_call_id=tool_call_id,
            name=name,
            reasoning_content=reasoning_content,
        )

        span_input_output_type_1_value_item.additional_properties = d
        return span_input_output_type_1_value_item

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
