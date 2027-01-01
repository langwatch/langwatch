from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange:
    """A score verdict's lowest and highest score; unset, a bound reads as 0 or 1.

    Attributes:
        min_ (float | Unset):
        max_ (float | Unset):
    """

    min_: float | Unset = UNSET
    max_: float | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        min_ = self.min_

        max_ = self.max_

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if min_ is not UNSET:
            field_dict["min"] = min_
        if max_ is not UNSET:
            field_dict["max"] = max_

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        min_ = d.pop("min", UNSET)

        max_ = d.pop("max", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine_range = cls(
            min_=min_,
            max_=max_,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine_range
