from __future__ import annotations

from collections.abc import ItemsView, Iterator, KeysView, Mapping, ValuesView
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
            if data in (
                1,
                7,
            ):
                return cast(Literal[1] | Literal[7], data)
            raise ValueError(f"days must be one of 1, 7, got '{data}'")

        days = _parse_days(d.pop("days"))

        start = d.pop("start")

        end = d.pop("end")

        post_api_monitors_estimate_response_200_type_0_window = cls(
            days=days,
            start=start,
            end=end,
        )

        return post_api_monitors_estimate_response_200_type_0_window

    def __getitem__(self, key: str) -> Any:
        return self.to_dict()[key]

    def __contains__(self, key: object) -> bool:
        return key in self.to_dict()

    def __iter__(self) -> Iterator[str]:
        return iter(self.to_dict())

    def __len__(self) -> int:
        return len(self.to_dict())

    def __bool__(self) -> bool:
        return True

    def __eq__(self, other: object) -> bool:
        if isinstance(other, self.__class__):
            return self.to_dict() == other.to_dict()
        return self.to_dict() == other if isinstance(other, dict) else NotImplemented

    def keys(self) -> KeysView[str]:
        return self.to_dict().keys()

    def values(self) -> ValuesView[Any]:
        return self.to_dict().values()

    def items(self) -> ItemsView[str, Any]:
        return self.to_dict().items()

    def get(self, key: str, default: Any = None) -> Any:
        return self.to_dict().get(key, default)
