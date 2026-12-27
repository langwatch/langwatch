from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiMonitorsBacktestBodyWindowType0")


@_attrs_define
class PostApiMonitorsBacktestBodyWindowType0:
    """
    Attributes:
        days (int):
    """

    days: int

    def to_dict(self) -> dict[str, Any]:
        days = self.days

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "days": days,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        days = d.pop("days")

        post_api_monitors_backtest_body_window_type_0 = cls(
            days=days,
        )

        return post_api_monitors_backtest_body_window_type_0
