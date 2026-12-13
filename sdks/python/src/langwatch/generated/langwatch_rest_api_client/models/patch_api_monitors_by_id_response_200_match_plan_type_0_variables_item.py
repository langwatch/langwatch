from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0_variables_item_source_type_0 import (
    PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItem")


@_attrs_define
class PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItem:
    """
    Attributes:
        name (str):
        app_function (None | str):
        text (str):
        source (None | PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0 | Unset):
        budget_tokens (int | Unset):
    """

    name: str
    app_function: None | str
    text: str
    source: None | PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0 | Unset = UNSET
    budget_tokens: int | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        app_function: None | str
        app_function = self.app_function

        text = self.text

        source: None | str | Unset
        if isinstance(self.source, Unset):
            source = UNSET
        elif isinstance(self.source, PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0):
            source = self.source.value
        else:
            source = self.source

        budget_tokens = self.budget_tokens

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
                "appFunction": app_function,
                "text": text,
            }
        )
        if source is not UNSET:
            field_dict["source"] = source
        if budget_tokens is not UNSET:
            field_dict["budgetTokens"] = budget_tokens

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

        def _parse_source(
            data: object,
        ) -> None | PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                source_type_0 = PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0(data)

                return source_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PatchApiMonitorsByIdResponse200MatchPlanType0VariablesItemSourceType0 | Unset, data)

        source = _parse_source(d.pop("source", UNSET))

        budget_tokens = d.pop("budgetTokens", UNSET)

        patch_api_monitors_by_id_response_200_match_plan_type_0_variables_item = cls(
            name=name,
            app_function=app_function,
            text=text,
            source=source,
            budget_tokens=budget_tokens,
        )

        return patch_api_monitors_by_id_response_200_match_plan_type_0_variables_item
