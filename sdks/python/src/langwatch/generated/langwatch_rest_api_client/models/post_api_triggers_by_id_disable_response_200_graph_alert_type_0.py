from __future__ import annotations

from collections.abc import ItemsView, Iterator, KeysView, Mapping, ValuesView
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_graph_alert_type_0_operator import (
    PostApiTriggersByIdDisableResponse200GraphAlertType0Operator,
)

T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200GraphAlertType0")


@_attrs_define
class PostApiTriggersByIdDisableResponse200GraphAlertType0:
    """
    Attributes:
        threshold (float):
        operator (PostApiTriggersByIdDisableResponse200GraphAlertType0Operator):
        time_period (Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]):
        series_name (str):
    """

    threshold: float
    operator: PostApiTriggersByIdDisableResponse200GraphAlertType0Operator
    time_period: Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]
    series_name: str

    def to_dict(self) -> dict[str, Any]:
        threshold = self.threshold

        operator = self.operator.value

        time_period: Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]
        time_period = self.time_period

        series_name = self.series_name

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "threshold": threshold,
                "operator": operator,
                "timePeriod": time_period,
                "seriesName": series_name,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        threshold = d.pop("threshold")

        operator = PostApiTriggersByIdDisableResponse200GraphAlertType0Operator(d.pop("operator"))

        def _parse_time_period(
            data: object,
        ) -> Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]:
            if data in (
                1,
                5,
                15,
                30,
                60,
                1440,
            ):
                return cast(Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60], data)
            raise ValueError(f"timePeriod must be one of 1, 5, 15, 30, 60, 1440, got '{data}'")

        time_period = _parse_time_period(d.pop("timePeriod"))

        series_name = d.pop("seriesName")

        post_api_triggers_by_id_disable_response_200_graph_alert_type_0 = cls(
            threshold=threshold,
            operator=operator,
            time_period=time_period,
            series_name=series_name,
        )

        return post_api_triggers_by_id_disable_response_200_graph_alert_type_0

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
