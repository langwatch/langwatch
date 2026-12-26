from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem:
    """
    Attributes:
        name (str):
        description (str | Unset):
    """

    name: str
    description: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        description = self.description

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
            }
        )
        if description is not UNSET:
            field_dict["description"] = description

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        name = d.pop("name")

        description = d.pop("description", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2_options_item = cls(
            name=name,
            description=description,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2_options_item
