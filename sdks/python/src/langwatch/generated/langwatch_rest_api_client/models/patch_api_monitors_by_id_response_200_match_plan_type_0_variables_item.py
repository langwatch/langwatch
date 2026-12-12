from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItem")


@_attrs_define
class PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItem:
    """
    Attributes:
        name (str):
        app_function (None | str):
        text (str):
    """

    name: str
    app_function: None | str
    text: str

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        app_function: None | str
        app_function = self.app_function

        text = self.text

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
                "appFunction": app_function,
                "text": text,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        name = d.pop("name")

        def _parse_app_function(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        app_function = _parse_app_function(d.pop("appFunction"))

        text = d.pop("text")

        patch_api_monitors_by_id_response_200_match_plan_type_0_variables_item = cls(
            name=name,
            app_function=app_function,
            text=text,
        )

        return patch_api_monitors_by_id_response_200_match_plan_type_0_variables_item
