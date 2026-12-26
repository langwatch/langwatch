from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_9_source import (
        SpanInputOutputType1ValueItemContentType0Type1ItemType9Source,
    )


T = TypeVar("T", bound="SpanInputOutputType1ValueItemContentType0Type1ItemType9")


@_attrs_define
class SpanInputOutputType1ValueItemContentType0Type1ItemType9:
    """
    Attributes:
        type_ (Literal['audio']):
        source (SpanInputOutputType1ValueItemContentType0Type1ItemType9Source):
    """

    type_: Literal["audio"]
    source: SpanInputOutputType1ValueItemContentType0Type1ItemType9Source
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        type_ = self.type_

        source = self.source.to_dict()

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "type": type_,
                "source": source,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.span_input_output_type_1_value_item_content_type_0_type_1_item_type_9_source import (
            SpanInputOutputType1ValueItemContentType0Type1ItemType9Source,
        )

        d = dict(src_dict)
        type_ = cast(Literal["audio"], d.pop("type"))
        if type_ != "audio":
            raise ValueError(f"type must match const 'audio', got '{type_}'")

        source = SpanInputOutputType1ValueItemContentType0Type1ItemType9Source.from_dict(d.pop("source"))

        span_input_output_type_1_value_item_content_type_0_type_1_item_type_9 = cls(
            type_=type_,
            source=source,
        )

        span_input_output_type_1_value_item_content_type_0_type_1_item_type_9.additional_properties = d
        return span_input_output_type_1_value_item_content_type_0_type_1_item_type_9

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
