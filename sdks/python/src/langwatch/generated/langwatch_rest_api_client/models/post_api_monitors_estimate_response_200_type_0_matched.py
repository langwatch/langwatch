from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiMonitorsEstimateResponse200Type0Matched")


@_attrs_define
class PostApiMonitorsEstimateResponse200Type0Matched:
    """
    Attributes:
        per_day (float):
        is_at_least (bool):
    """

    per_day: float
    is_at_least: bool

    def to_dict(self) -> dict[str, Any]:
        per_day = self.per_day

        is_at_least = self.is_at_least

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "perDay": per_day,
                "isAtLeast": is_at_least,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        per_day = d.pop("perDay")

        is_at_least = d.pop("isAtLeast")

        post_api_monitors_estimate_response_200_type_0_matched = cls(
            per_day=per_day,
            is_at_least=is_at_least,
        )

        return post_api_monitors_estimate_response_200_type_0_matched
