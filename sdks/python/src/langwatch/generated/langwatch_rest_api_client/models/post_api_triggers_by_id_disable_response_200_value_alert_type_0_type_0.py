from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0_operator import (
    PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Operator,
)

if TYPE_CHECKING:
    from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0_batch import (
        PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Batch,
    )


T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200ValueAlertType0Type0")


@_attrs_define
class PostApiTriggersByIdDisableResponse200ValueAlertType0Type0:
    """
    Attributes:
        operator (PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Operator): How the value compares to the
            threshold.
        threshold (float): The line the value is compared to.
        min_results (int): When the statement selects a count AS n, a value made of fewer results never fires and leaves
            an open incident as it is. Default: 20.
        cooldown_minutes (int): Minutes after an incident resolves before the same group can fire again. Default: 60.
        batch (PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Batch): Set on an alert that follows a batch-
            level online evaluation: it fires once per settled window, on the window's pass rate, average score or judged
            count, or when the window stopped early (capped, limited or failed). The window replaces timePeriod.
    """

    operator: PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Operator
    threshold: float
    batch: PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Batch
    min_results: int = 20
    cooldown_minutes: int = 60

    def to_dict(self) -> dict[str, Any]:
        operator = self.operator.value

        threshold = self.threshold

        min_results = self.min_results

        cooldown_minutes = self.cooldown_minutes

        batch = self.batch.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
                "minResults": min_results,
                "cooldownMinutes": cooldown_minutes,
                "batch": batch,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0_batch import (
            PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Batch,
        )

        d = dict(src_dict)
        operator = PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Operator(d.pop("operator"))

        threshold = d.pop("threshold")

        min_results = d.pop("minResults")

        cooldown_minutes = d.pop("cooldownMinutes")

        batch = PostApiTriggersByIdDisableResponse200ValueAlertType0Type0Batch.from_dict(d.pop("batch"))

        post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0 = cls(
            operator=operator,
            threshold=threshold,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
            batch=batch,
        )

        return post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0
