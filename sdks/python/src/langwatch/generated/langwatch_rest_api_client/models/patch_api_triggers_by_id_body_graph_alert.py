from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.patch_api_triggers_by_id_body_graph_alert_operator import PatchApiTriggersByIdBodyGraphAlertOperator

T = TypeVar("T", bound="PatchApiTriggersByIdBodyGraphAlert")


@_attrs_define
class PatchApiTriggersByIdBodyGraphAlert:
    """The rule this alert fires by. Only for an automation that is one.

    Attributes:
        threshold (float):
        operator (PatchApiTriggersByIdBodyGraphAlertOperator):
        time_period (Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]):
        series_name (str):
    """

    threshold: float
    operator: PatchApiTriggersByIdBodyGraphAlertOperator
    time_period: Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]
    series_name: str
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        threshold = self.threshold

        operator = self.operator.value

        time_period: Literal[1440] | Literal[15] | Literal[1] | Literal[30] | Literal[5] | Literal[60]
        time_period = self.time_period

        series_name = self.series_name

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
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

        operator = PatchApiTriggersByIdBodyGraphAlertOperator(d.pop("operator"))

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

        patch_api_triggers_by_id_body_graph_alert = cls(
            threshold=threshold,
            operator=operator,
            time_period=time_period,
            series_name=series_name,
        )

        patch_api_triggers_by_id_body_graph_alert.additional_properties = d
        return patch_api_triggers_by_id_body_graph_alert

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
