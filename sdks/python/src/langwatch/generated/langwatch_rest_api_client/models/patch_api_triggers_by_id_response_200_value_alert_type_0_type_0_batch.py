from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.patch_api_triggers_by_id_response_200_value_alert_type_0_type_0_batch_metric import (
    PatchApiTriggersByIdResponse200ValueAlertType0Type0BatchMetric,
)

T = TypeVar("T", bound="PatchApiTriggersByIdResponse200ValueAlertType0Type0Batch")


@_attrs_define
class PatchApiTriggersByIdResponse200ValueAlertType0Type0Batch:
    """Set on an alert that follows a batch-level online evaluation: it fires once per settled window, on the window's pass
    rate, average score or judged count, or when the window stopped early (capped, limited or failed). The window
    replaces timePeriod.

        Attributes:
            metric (PatchApiTriggersByIdResponse200ValueAlertType0Type0BatchMetric):
    """

    metric: PatchApiTriggersByIdResponse200ValueAlertType0Type0BatchMetric

    def to_dict(self) -> dict[str, Any]:
        metric = self.metric.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "metric": metric,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        metric = PatchApiTriggersByIdResponse200ValueAlertType0Type0BatchMetric(d.pop("metric"))

        patch_api_triggers_by_id_response_200_value_alert_type_0_type_0_batch = cls(
            metric=metric,
        )

        return patch_api_triggers_by_id_response_200_value_alert_type_0_type_0_batch
