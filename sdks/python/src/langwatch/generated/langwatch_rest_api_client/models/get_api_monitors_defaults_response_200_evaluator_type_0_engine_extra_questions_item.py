from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_kind import (
    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemKind,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_options_item import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemOptionsItem,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_range import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemRange,
    )


T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItem")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItem:
    """
    Attributes:
        kind (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemKind):
        instructions (str):
        id (str | Unset):
        range_ (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemRange | Unset):
        options (list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemOptionsItem] | Unset):
    """

    kind: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemKind
    instructions: str
    id: str | Unset = UNSET
    range_: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemRange | Unset = UNSET
    options: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemOptionsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind.value

        instructions = self.instructions

        id = self.id

        range_: dict[str, Any] | Unset = UNSET
        if not isinstance(self.range_, Unset):
            range_ = self.range_.to_dict()

        options: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.options, Unset):
            options = []
            for options_item_data in self.options:
                options_item = options_item_data.to_dict()
                options.append(options_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "instructions": instructions,
            }
        )
        if id is not UNSET:
            field_dict["id"] = id
        if range_ is not UNSET:
            field_dict["range"] = range_
        if options is not UNSET:
            field_dict["options"] = options

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_options_item import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemOptionsItem,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_range import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemRange,
        )

        d = dict(src_dict)
        kind = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemKind(d.pop("kind"))

        instructions = d.pop("instructions")

        id = d.pop("id", UNSET)

        _range_ = d.pop("range", UNSET)
        range_: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemRange | Unset
        if isinstance(_range_, Unset):
            range_ = UNSET
        else:
            range_ = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemRange.from_dict(_range_)

        _options = d.pop("options", UNSET)
        options: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemOptionsItem] | Unset = (
            UNSET
        )
        if _options is not UNSET:
            options = []
            for options_item_data in _options:
                options_item = (
                    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemOptionsItem.from_dict(
                        options_item_data
                    )
                )

                options.append(options_item)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item = cls(
            kind=kind,
            instructions=instructions,
            id=id,
            range_=range_,
            options=options,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item
