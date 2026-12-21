from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_operator import (
    PostApiTriggersByIdDisableResponse200ValueAlertType0Operator,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_batch import (
        PostApiTriggersByIdDisableResponse200ValueAlertType0Batch,
    )


T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200ValueAlertType0")


@_attrs_define
class PostApiTriggersByIdDisableResponse200ValueAlertType0:
    """
    Attributes:
        operator (PostApiTriggersByIdDisableResponse200ValueAlertType0Operator): How the value compares to the
            threshold.
        threshold (float): The line the value is compared to.
        min_results (int): When the statement selects a count AS n, a value made of fewer results never fires and leaves
            an open incident as it is. Not used with batch. Default: 20.
        cooldown_minutes (int): Minutes after an incident resolves before the same group can fire again. Not used with
            batch: a batch alert fires at most once per settled window. Default: 60.
        time_period (int | Unset): The window in minutes, bound to the statement's dashboard period parameters. It is
            checked every twelfth of the window, and at most once a minute. Not sent with batch.
        batch (PostApiTriggersByIdDisableResponse200ValueAlertType0Batch | Unset): Set on an alert that follows a batch-
            level online evaluation: it fires once per settled window, on the window's pass rate, average score or judged
            count, or when the window stopped early (capped, limited or failed). Send it instead of timePeriod, with
            monitorId naming the online evaluation. For pass_rate the threshold is a fraction from 0 to 1 (0.9 is 90%).
    """

    operator: PostApiTriggersByIdDisableResponse200ValueAlertType0Operator
    threshold: float
    min_results: int = 20
    cooldown_minutes: int = 60
    time_period: int | Unset = UNSET
    batch: PostApiTriggersByIdDisableResponse200ValueAlertType0Batch | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        operator = self.operator.value

        threshold = self.threshold

        min_results = self.min_results

        cooldown_minutes = self.cooldown_minutes

        time_period = self.time_period

        batch: dict[str, Any] | Unset = UNSET
        if not isinstance(self.batch, Unset):
            batch = self.batch.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
                "minResults": min_results,
                "cooldownMinutes": cooldown_minutes,
            }
        )
        if time_period is not UNSET:
            field_dict["timePeriod"] = time_period
        if batch is not UNSET:
            field_dict["batch"] = batch

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_batch import (
            PostApiTriggersByIdDisableResponse200ValueAlertType0Batch,
        )

        d = dict(src_dict)
        operator = PostApiTriggersByIdDisableResponse200ValueAlertType0Operator(d.pop("operator"))

        threshold = d.pop("threshold")

        min_results = d.pop("minResults")

        cooldown_minutes = d.pop("cooldownMinutes")

        time_period = d.pop("timePeriod", UNSET)

        _batch = d.pop("batch", UNSET)
        batch: PostApiTriggersByIdDisableResponse200ValueAlertType0Batch | Unset
        if isinstance(_batch, Unset):
            batch = UNSET
        else:
            batch = PostApiTriggersByIdDisableResponse200ValueAlertType0Batch.from_dict(_batch)

        post_api_triggers_by_id_disable_response_200_value_alert_type_0 = cls(
            operator=operator,
            threshold=threshold,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
            time_period=time_period,
            batch=batch,
        )

        return post_api_triggers_by_id_disable_response_200_value_alert_type_0
