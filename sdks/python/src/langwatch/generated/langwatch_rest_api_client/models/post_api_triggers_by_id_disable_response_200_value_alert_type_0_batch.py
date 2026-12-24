from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_batch_metric import (
    PostApiTriggersByIdDisableResponse200ValueAlertType0BatchMetric,
)

T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200ValueAlertType0Batch")


@_attrs_define
class PostApiTriggersByIdDisableResponse200ValueAlertType0Batch:
    """Set on an alert that follows a batch-level online evaluation: it fires once per settled window, on the window's pass
    rate, average score or judged count, or when the window stopped early (capped, limited or failed). Send it instead
    of timePeriod, with monitorId naming the online evaluation. For pass_rate the threshold is a fraction from 0 to 1
    (0.9 is 90%).

        Attributes:
            metric (PostApiTriggersByIdDisableResponse200ValueAlertType0BatchMetric):
    """

    metric: PostApiTriggersByIdDisableResponse200ValueAlertType0BatchMetric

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
        metric = PostApiTriggersByIdDisableResponse200ValueAlertType0BatchMetric(d.pop("metric"))

        post_api_triggers_by_id_disable_response_200_value_alert_type_0_batch = cls(
            metric=metric,
        )

        return post_api_triggers_by_id_disable_response_200_value_alert_type_0_batch
