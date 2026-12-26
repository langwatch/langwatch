from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1_range import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range,
    )


T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1:
    """
    Attributes:
        kind (Literal['score']):
        instructions (str):
        range_ (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range): The lowest and
            highest score: 2 to 10 whole levels, such as 1 to 5.
        id (str | Unset):
    """

    kind: Literal["score"]
    instructions: str
    range_: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range
    id: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        instructions = self.instructions

        range_ = self.range_.to_dict()

        id = self.id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "instructions": instructions,
                "range": range_,
            }
        )
        if id is not UNSET:
            field_dict["id"] = id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1_range import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range,
        )

        d = dict(src_dict)
        kind = cast(Literal["score"], d.pop("kind"))
        if kind != "score":
            raise ValueError(f"kind must match const 'score', got '{kind}'")

        instructions = d.pop("instructions")

        range_ = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range.from_dict(
            d.pop("range")
        )

        id = d.pop("id", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1 = cls(
            kind=kind,
            instructions=instructions,
            range_=range_,
            id=id,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1
