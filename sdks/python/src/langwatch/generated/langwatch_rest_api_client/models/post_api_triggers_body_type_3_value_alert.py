from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_triggers_body_type_3_value_alert_operator import PostApiTriggersBodyType3ValueAlertOperator
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_triggers_body_type_3_value_alert_batch import PostApiTriggersBodyType3ValueAlertBatch


T = TypeVar("T", bound="PostApiTriggersBodyType3ValueAlert")


@_attrs_define
class PostApiTriggersBodyType3ValueAlert:
    """The rule an alert on a query's value fires by: operator, threshold, window in minutes, the fewest results a value
    may be made of, and the cooldown after an incident resolves. Only with a `query` that selects `AS value`.

        Attributes:
            operator (PostApiTriggersBodyType3ValueAlertOperator): How the value compares to the threshold.
            threshold (float): The line the value is compared to.
            min_results (int | Unset): When the statement selects a count AS n, a value made of fewer results never fires
                and leaves an open incident as it is. Not used with batch. Default: 20.
            cooldown_minutes (int | Unset): Minutes after an incident resolves before the same group can fire again. Not
                used with batch: a batch alert fires at most once per settled window. Default: 60.
            time_period (int | Unset): The window in minutes, bound to the statement's dashboard period parameters. It is
                checked every twelfth of the window, and at most once a minute. Not sent with batch.
            batch (PostApiTriggersBodyType3ValueAlertBatch | Unset): Set on an alert that follows a batch-level online
                evaluation: it fires once per settled window, on the window's pass rate, average score or judged count, or when
                the window stopped early (capped, limited or failed). Send it instead of timePeriod, with monitorId naming the
                online evaluation. For pass_rate the threshold is a fraction from 0 to 1 (0.9 is 90%).
    """

    operator: PostApiTriggersBodyType3ValueAlertOperator
    threshold: float
    min_results: int | Unset = 20
    cooldown_minutes: int | Unset = 60
    time_period: int | Unset = UNSET
    batch: PostApiTriggersBodyType3ValueAlertBatch | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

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
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
            }
        )
        if min_results is not UNSET:
            field_dict["minResults"] = min_results
        if cooldown_minutes is not UNSET:
            field_dict["cooldownMinutes"] = cooldown_minutes
        if time_period is not UNSET:
            field_dict["timePeriod"] = time_period
        if batch is not UNSET:
            field_dict["batch"] = batch

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_triggers_body_type_3_value_alert_batch import PostApiTriggersBodyType3ValueAlertBatch

        d = dict(src_dict)
        operator = PostApiTriggersBodyType3ValueAlertOperator(d.pop("operator"))

        threshold = d.pop("threshold")

        min_results = d.pop("minResults", UNSET)

        cooldown_minutes = d.pop("cooldownMinutes", UNSET)

        time_period = d.pop("timePeriod", UNSET)

        _batch = d.pop("batch", UNSET)
        batch: PostApiTriggersBodyType3ValueAlertBatch | Unset
        if isinstance(_batch, Unset):
            batch = UNSET
        else:
            batch = PostApiTriggersBodyType3ValueAlertBatch.from_dict(_batch)

        post_api_triggers_body_type_3_value_alert = cls(
            operator=operator,
            threshold=threshold,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
            time_period=time_period,
            batch=batch,
        )

        post_api_triggers_body_type_3_value_alert.additional_properties = d
        return post_api_triggers_body_type_3_value_alert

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
