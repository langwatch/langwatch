from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.hoisted_0_type import Hoisted0Type
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.hoisted_0_properties import Hoisted0Properties


T = TypeVar("T", bound="Hoisted0")


@_attrs_define
class Hoisted0:
    """
    Attributes:
        type_ (Hoisted0Type | Unset):
        description (str | Unset):
        default (Any | Unset): Any JSON value: a string, number, boolean, null, array, or object.
        enum (list[bool | float | None | str] | Unset):
        properties (Hoisted0Properties | Unset):
        required (list[str] | Unset):
        items (Hoisted0 | Unset):
    """

    type_: Hoisted0Type | Unset = UNSET
    description: str | Unset = UNSET
    default: Any | Unset = UNSET
    enum: list[bool | float | None | str] | Unset = UNSET
    properties: Hoisted0Properties | Unset = UNSET
    required: list[str] | Unset = UNSET
    items: Hoisted0 | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        type_: str | Unset = UNSET
        if not isinstance(self.type_, Unset):
            type_ = self.type_.value

        description = self.description

        default = self.default

        enum: list[bool | float | None | str] | Unset = UNSET
        if not isinstance(self.enum, Unset):
            enum = []
            for enum_item_data in self.enum:
                enum_item: bool | float | None | str
                enum_item = enum_item_data
                enum.append(enum_item)

        properties: dict[str, Any] | Unset = UNSET
        if not isinstance(self.properties, Unset):
            properties = self.properties.to_dict()

        required: list[str] | Unset = UNSET
        if not isinstance(self.required, Unset):
            required = self.required

        items: dict[str, Any] | Unset = UNSET
        if not isinstance(self.items, Unset):
            items = self.items.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if type_ is not UNSET:
            field_dict["type"] = type_
        if description is not UNSET:
            field_dict["description"] = description
        if default is not UNSET:
            field_dict["default"] = default
        if enum is not UNSET:
            field_dict["enum"] = enum
        if properties is not UNSET:
            field_dict["properties"] = properties
        if required is not UNSET:
            field_dict["required"] = required
        if items is not UNSET:
            field_dict["items"] = items

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.hoisted_0_properties import Hoisted0Properties

        d = dict(src_dict)
        _type_ = d.pop("type", UNSET)
        type_: Hoisted0Type | Unset
        if isinstance(_type_, Unset):
            type_ = UNSET
        else:
            type_ = Hoisted0Type(_type_)

        description = d.pop("description", UNSET)

        default = d.pop("default", UNSET)

        _enum = d.pop("enum", UNSET)
        enum: list[bool | float | None | str] | Unset = UNSET
        if _enum is not UNSET:
            enum = []
            for enum_item_data in _enum:

                def _parse_enum_item(data: object) -> bool | float | None | str:
                    if data is None:
                        return data
                    return cast(bool | float | None | str, data)

                enum_item = _parse_enum_item(enum_item_data)

                enum.append(enum_item)

        _properties = d.pop("properties", UNSET)
        properties: Hoisted0Properties | Unset
        if isinstance(_properties, Unset):
            properties = UNSET
        else:
            properties = Hoisted0Properties.from_dict(_properties)

        required = cast(list[str], d.pop("required", UNSET))

        _items = d.pop("items", UNSET)
        items: Hoisted0 | Unset
        if isinstance(_items, Unset):
            items = UNSET
        else:
            items = Hoisted0.from_dict(_items)

        hoisted_0 = cls(
            type_=type_,
            description=description,
            default=default,
            enum=enum,
            properties=properties,
            required=required,
            items=items,
        )

        return hoisted_0
