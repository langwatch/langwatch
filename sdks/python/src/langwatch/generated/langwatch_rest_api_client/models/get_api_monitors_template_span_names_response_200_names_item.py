from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsTemplateSpanNamesResponse200NamesItem")


@_attrs_define
class GetApiMonitorsTemplateSpanNamesResponse200NamesItem:
    """
    Attributes:
        name (str):
        count (float):
    """

    name: str
    count: float

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        count = self.count

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
                "count": count,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        name = d.pop("name")

        count = d.pop("count")

        get_api_monitors_template_span_names_response_200_names_item = cls(
            name=name,
            count=count,
        )

        return get_api_monitors_template_span_names_response_200_names_item
