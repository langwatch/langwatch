from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_triggers_body_type_2_value_alert_operator import PostApiTriggersBodyType2ValueAlertOperator
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_triggers_body_type_2_value_alert_batch import PostApiTriggersBodyType2ValueAlertBatch


T = TypeVar("T", bound="PostApiTriggersBodyType2ValueAlert")


@_attrs_define
class PostApiTriggersBodyType2ValueAlert:
    """The rule an alert on a query's value fires by: operator, threshold, window in minutes, the fewest results a value
    may be made of, and the cooldown after an incident resolves. Only with a `query` that selects `AS value`.

        Attributes:
            operator (PostApiTriggersBodyType2ValueAlertOperator): How the value compares to the threshold.
            threshold (float): The line the value is compared to.
            time_period (int): The window in minutes, bound to the statement's dashboard period parameters. It is checked
                every twelfth of the window, and at most once a minute.
            min_results (int | Unset): When the statement selects a count AS n, a value made of fewer results never fires
                and leaves an open incident as it is. Default: 20.
            cooldown_minutes (int | Unset): Minutes after an incident resolves before the same group can fire again.
                Default: 60.
            batch (PostApiTriggersBodyType2ValueAlertBatch | Unset): Set on an alert that follows a batch-level online
                evaluation: it fires once per settled window, on the window's pass rate, average score or judged count, or when
                the window stopped early (capped, limited or failed). The window replaces timePeriod.
    """

    operator: PostApiTriggersBodyType2ValueAlertOperator
    threshold: float
    time_period: int
    min_results: int | Unset = 20
    cooldown_minutes: int | Unset = 60
    batch: PostApiTriggersBodyType2ValueAlertBatch | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        operator = self.operator.value

        threshold = self.threshold

        time_period = self.time_period

        min_results = self.min_results

        cooldown_minutes = self.cooldown_minutes

        batch: dict[str, Any] | Unset = UNSET
        if not isinstance(self.batch, Unset):
            batch = self.batch.to_dict()

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
                "timePeriod": time_period,
            }
        )
        if min_results is not UNSET:
            field_dict["minResults"] = min_results
        if cooldown_minutes is not UNSET:
            field_dict["cooldownMinutes"] = cooldown_minutes
        if batch is not UNSET:
            field_dict["batch"] = batch

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_triggers_body_type_2_value_alert_batch import PostApiTriggersBodyType2ValueAlertBatch

        d = dict(src_dict)
        operator = PostApiTriggersBodyType2ValueAlertOperator(d.pop("operator"))

        threshold = d.pop("threshold")

        time_period = d.pop("timePeriod")

        min_results = d.pop("minResults", UNSET)

        cooldown_minutes = d.pop("cooldownMinutes", UNSET)

        _batch = d.pop("batch", UNSET)
        batch: PostApiTriggersBodyType2ValueAlertBatch | Unset
        if isinstance(_batch, Unset):
            batch = UNSET
        else:
            batch = PostApiTriggersBodyType2ValueAlertBatch.from_dict(_batch)

        post_api_triggers_body_type_2_value_alert = cls(
            operator=operator,
            threshold=threshold,
            time_period=time_period,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
            batch=batch,
        )

        post_api_triggers_body_type_2_value_alert.additional_properties = d
        return post_api_triggers_body_type_2_value_alert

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
