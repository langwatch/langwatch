from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiMonitorsDescribeQueryBodyScheduleType0")


@_attrs_define
class PostApiMonitorsDescribeQueryBodyScheduleType0:
    """
    Attributes:
        cron (str):
        timezone (str):
        window_days (int | Unset):
    """

    cron: str
    timezone: str
    window_days: int | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        cron = self.cron

        timezone = self.timezone

        window_days = self.window_days

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "cron": cron,
                "timezone": timezone,
            }
        )
        if window_days is not UNSET:
            field_dict["windowDays"] = window_days

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        cron = d.pop("cron")

        timezone = d.pop("timezone")

        window_days = d.pop("windowDays", UNSET)

        post_api_monitors_describe_query_body_schedule_type_0 = cls(
            cron=cron,
            timezone=timezone,
            window_days=window_days,
        )

        return post_api_monitors_describe_query_body_schedule_type_0
