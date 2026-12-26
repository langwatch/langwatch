from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2_options_item import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem,
    )


T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2:
    """
    Attributes:
        kind (Literal['category']):
        instructions (str):
        options (list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem]):
        id (str | Unset):
    """

    kind: Literal["category"]
    instructions: str
    options: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem]
    id: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        instructions = self.instructions

        options = []
        for options_item_data in self.options:
            options_item = options_item_data.to_dict()
            options.append(options_item)

        id = self.id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "instructions": instructions,
                "options": options,
            }
        )
        if id is not UNSET:
            field_dict["id"] = id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2_options_item import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem,
        )

        d = dict(src_dict)
        kind = cast(Literal["category"], d.pop("kind"))
        if kind != "category":
            raise ValueError(f"kind must match const 'category', got '{kind}'")

        instructions = d.pop("instructions")

        options = []
        _options = d.pop("options")
        for options_item_data in _options:
            options_item = (
                GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2OptionsItem.from_dict(
                    options_item_data
                )
            )

            options.append(options_item)

        id = d.pop("id", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2 = cls(
            kind=kind,
            instructions=instructions,
            options=options,
            id=id,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2
