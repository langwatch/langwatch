from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_insights_response_200_item_board_type_0_widget_type_0 import (
        GetApiInsightsResponse200ItemBoardType0WidgetType0,
    )


T = TypeVar("T", bound="GetApiInsightsResponse200ItemBoardType0")


@_attrs_define
class GetApiInsightsResponse200ItemBoardType0:
    """
    Attributes:
        id (str):
        name (str):
        widget (GetApiInsightsResponse200ItemBoardType0WidgetType0 | None):
    """

    id: str
    name: str
    widget: GetApiInsightsResponse200ItemBoardType0WidgetType0 | None

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_insights_response_200_item_board_type_0_widget_type_0 import (
            GetApiInsightsResponse200ItemBoardType0WidgetType0,
        )

        id = self.id

        name = self.name

        widget: dict[str, Any] | None
        if isinstance(self.widget, GetApiInsightsResponse200ItemBoardType0WidgetType0):
            widget = self.widget.to_dict()
        else:
            widget = self.widget

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
                "widget": widget,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_insights_response_200_item_board_type_0_widget_type_0 import (
            GetApiInsightsResponse200ItemBoardType0WidgetType0,
        )

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        def _parse_widget(data: object) -> GetApiInsightsResponse200ItemBoardType0WidgetType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                widget_type_0 = GetApiInsightsResponse200ItemBoardType0WidgetType0.from_dict(data)

                return widget_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsResponse200ItemBoardType0WidgetType0 | None, data)

        widget = _parse_widget(d.pop("widget"))

        get_api_insights_response_200_item_board_type_0 = cls(
            id=id,
            name=name,
            widget=widget,
        )

        return get_api_insights_response_200_item_board_type_0
