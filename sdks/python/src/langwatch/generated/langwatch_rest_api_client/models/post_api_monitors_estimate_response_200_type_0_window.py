from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_response_200_type_0_window_days import (
    PostApiMonitorsEstimateResponse200Type0WindowDays,
)

T = TypeVar("T", bound="PostApiMonitorsEstimateResponse200Type0Window")


@_attrs_define
class PostApiMonitorsEstimateResponse200Type0Window:
    """
    Attributes:
        days (PostApiMonitorsEstimateResponse200Type0WindowDays):
        start (str):
        end (str):
    """

    days: PostApiMonitorsEstimateResponse200Type0WindowDays
    start: str
    end: str

    def to_dict(self) -> dict[str, Any]:
        days = self.days.value

        start = self.start

        end = self.end

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "days": days,
                "start": start,
                "end": end,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        days = PostApiMonitorsEstimateResponse200Type0WindowDays(d.pop("days"))

        start = d.pop("start")

        end = d.pop("end")

        post_api_monitors_estimate_response_200_type_0_window = cls(
            days=days,
            start=start,
            end=end,
        )

        return post_api_monitors_estimate_response_200_type_0_window
