from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1Range:
    """The lowest and highest score: 2 to 10 whole levels, such as 1 to 5.

    Attributes:
        min_ (int):
        max_ (int):
    """

    min_: int
    max_: int

    def to_dict(self) -> dict[str, Any]:
        min_ = self.min_

        max_ = self.max_

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "min": min_,
                "max": max_,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        min_ = d.pop("min")

        max_ = d.pop("max")

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1_range = cls(
            min_=min_,
            max_=max_,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1_range
