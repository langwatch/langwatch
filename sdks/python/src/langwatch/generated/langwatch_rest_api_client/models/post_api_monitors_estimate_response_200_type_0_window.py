from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiMonitorsEstimateResponse200Type0Window")


@_attrs_define
class PostApiMonitorsEstimateResponse200Type0Window:
    """
    Attributes:
        days (Literal[1] | Literal[7]):
        start (str):
        end (str):
    """

    days: Literal[1] | Literal[7]
    start: str
    end: str

    def to_dict(self) -> dict[str, Any]:
        days: Literal[1] | Literal[7]
        days = self.days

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

        def _parse_days(data: object) -> Literal[1] | Literal[7]:
            days_type_0 = cast(Literal[1], data)
            if days_type_0 != 1:
                raise ValueError(f"days_type_0 must match const 1, got '{days_type_0}'")
            return days_type_0
            days_type_1 = cast(Literal[7], data)
            if days_type_1 != 7:
                raise ValueError(f"days_type_1 must match const 7, got '{days_type_1}'")
            return days_type_1

        days = _parse_days(d.pop("days"))

        start = d.pop("start")

        end = d.pop("end")

        post_api_monitors_estimate_response_200_type_0_window = cls(
            days=days,
            start=start,
            end=end,
        )

        return post_api_monitors_estimate_response_200_type_0_window
