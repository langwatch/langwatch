from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_1_operator import (
    PostApiTriggersByIdDisableResponse200ValueAlertType0Type1Operator,
)

T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200ValueAlertType0Type1")


@_attrs_define
class PostApiTriggersByIdDisableResponse200ValueAlertType0Type1:
    """
    Attributes:
        operator (PostApiTriggersByIdDisableResponse200ValueAlertType0Type1Operator): How the value compares to the
            threshold.
        threshold (float): The line the value is compared to.
        min_results (int): When the statement selects a count AS n, a value made of fewer results never fires and leaves
            an open incident as it is. Default: 20.
        cooldown_minutes (int): Minutes after an incident resolves before the same group can fire again. Default: 60.
        time_period (int): The window in minutes, bound to the statement's dashboard period parameters. It is checked
            every twelfth of the window, and at most once a minute.
    """

    operator: PostApiTriggersByIdDisableResponse200ValueAlertType0Type1Operator
    threshold: float
    time_period: int
    min_results: int = 20
    cooldown_minutes: int = 60

    def to_dict(self) -> dict[str, Any]:
        operator = self.operator.value

        threshold = self.threshold

        min_results = self.min_results

        cooldown_minutes = self.cooldown_minutes

        time_period = self.time_period

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
                "minResults": min_results,
                "cooldownMinutes": cooldown_minutes,
                "timePeriod": time_period,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        operator = PostApiTriggersByIdDisableResponse200ValueAlertType0Type1Operator(d.pop("operator"))

        threshold = d.pop("threshold")

        min_results = d.pop("minResults")

        cooldown_minutes = d.pop("cooldownMinutes")

        time_period = d.pop("timePeriod")

        post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_1 = cls(
            operator=operator,
            threshold=threshold,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
            time_period=time_period,
        )

        return post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_1
