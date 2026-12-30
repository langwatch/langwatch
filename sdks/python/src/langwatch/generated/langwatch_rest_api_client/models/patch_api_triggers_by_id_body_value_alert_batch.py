from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.patch_api_triggers_by_id_body_value_alert_batch_metric import (
    PatchApiTriggersByIdBodyValueAlertBatchMetric,
)

T = TypeVar("T", bound="PatchApiTriggersByIdBodyValueAlertBatch")


@_attrs_define
class PatchApiTriggersByIdBodyValueAlertBatch:
    """Set on an alert that follows a batch-level online evaluation: it fires once per settled window, on the window's pass
    rate, average score or judged count, or when the window stopped early (capped, limited or failed). Send it instead
    of timePeriod, with monitorId naming the online evaluation. For pass_rate the threshold is a fraction from 0 to 1
    (0.9 is 90%).

        Attributes:
            metric (PatchApiTriggersByIdBodyValueAlertBatchMetric):
    """

    metric: PatchApiTriggersByIdBodyValueAlertBatchMetric
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        metric = self.metric.value

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "metric": metric,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        metric = PatchApiTriggersByIdBodyValueAlertBatchMetric(d.pop("metric"))

        patch_api_triggers_by_id_body_value_alert_batch = cls(
            metric=metric,
        )

        patch_api_triggers_by_id_body_value_alert_batch.additional_properties = d
        return patch_api_triggers_by_id_body_value_alert_batch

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
