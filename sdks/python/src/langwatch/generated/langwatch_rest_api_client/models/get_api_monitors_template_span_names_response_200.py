from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_template_span_names_response_200_names_item import (
        GetApiMonitorsTemplateSpanNamesResponse200NamesItem,
    )


T = TypeVar("T", bound="GetApiMonitorsTemplateSpanNamesResponse200")


@_attrs_define
class GetApiMonitorsTemplateSpanNamesResponse200:
    """
    Attributes:
        names (list[GetApiMonitorsTemplateSpanNamesResponse200NamesItem]):
    """

    names: list[GetApiMonitorsTemplateSpanNamesResponse200NamesItem]

    def to_dict(self) -> dict[str, Any]:
        names = []
        for names_item_data in self.names:
            names_item = names_item_data.to_dict()
            names.append(names_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "names": names,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_template_span_names_response_200_names_item import (
            GetApiMonitorsTemplateSpanNamesResponse200NamesItem,
        )

        d = dict(src_dict)
        names = []
        _names = d.pop("names")
        for names_item_data in _names:
            names_item = GetApiMonitorsTemplateSpanNamesResponse200NamesItem.from_dict(names_item_data)

            names.append(names_item)

        get_api_monitors_template_span_names_response_200 = cls(
            names=names,
        )

        return get_api_monitors_template_span_names_response_200
