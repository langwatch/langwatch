from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.hoisted_0 import Hoisted0


T = TypeVar("T", bound="ListAgentsResponse200DataItemFixtureTypesItem")


@_attrs_define
class ListAgentsResponse200DataItemFixtureTypesItem:
    """
    Attributes:
        name (str):
        list_ (bool):
        schema (Hoisted0):
        description (str | Unset):
    """

    name: str
    list_: bool
    schema: Hoisted0
    description: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        list_ = self.list_

        schema = self.schema.to_dict()

        description = self.description

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
                "list": list_,
                "schema": schema,
            }
        )
        if description is not UNSET:
            field_dict["description"] = description

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.hoisted_0 import Hoisted0

        d = dict(src_dict)
        name = d.pop("name")

        list_ = d.pop("list")

        schema = Hoisted0.from_dict(d.pop("schema"))

        description = d.pop("description", UNSET)

        list_agents_response_200_data_item_fixture_types_item = cls(
            name=name,
            list_=list_,
            schema=schema,
            description=description,
        )

        return list_agents_response_200_data_item_fixture_types_item
