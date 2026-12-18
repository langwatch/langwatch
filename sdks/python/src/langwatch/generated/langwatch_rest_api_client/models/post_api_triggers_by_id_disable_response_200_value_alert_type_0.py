from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_operator import (
    PostApiTriggersByIdDisableResponse200ValueAlertType0Operator,
)

T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200ValueAlertType0")


@_attrs_define
class PostApiTriggersByIdDisableResponse200ValueAlertType0:
    """
    Attributes:
        operator (PostApiTriggersByIdDisableResponse200ValueAlertType0Operator): How the value compares to the
            threshold.
        threshold (float): The line the value is compared to.
        time_period (int): The window in minutes, bound to the statement's dashboard period parameters. It is checked
            every twelfth of the window, and at most once a minute.
        min_results (int): When the statement selects a count AS n, a value made of fewer results never fires and leaves
            an open incident as it is. Default: 20.
        cooldown_minutes (int): Minutes after an incident resolves before the same group can fire again. Default: 60.
    """

    operator: PostApiTriggersByIdDisableResponse200ValueAlertType0Operator
    threshold: float
    time_period: int
    min_results: int = 20
    cooldown_minutes: int = 60

    def to_dict(self) -> dict[str, Any]:
        operator = self.operator.value

        threshold = self.threshold

        time_period = self.time_period

        min_results = self.min_results

        cooldown_minutes = self.cooldown_minutes

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
                "timePeriod": time_period,
                "minResults": min_results,
                "cooldownMinutes": cooldown_minutes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        operator = PostApiTriggersByIdDisableResponse200ValueAlertType0Operator(d.pop("operator"))

        threshold = d.pop("threshold")

        time_period = d.pop("timePeriod")

        min_results = d.pop("minResults")

        cooldown_minutes = d.pop("cooldownMinutes")

        post_api_triggers_by_id_disable_response_200_value_alert_type_0 = cls(
            operator=operator,
            threshold=threshold,
            time_period=time_period,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
        )

        return post_api_triggers_by_id_disable_response_200_value_alert_type_0
