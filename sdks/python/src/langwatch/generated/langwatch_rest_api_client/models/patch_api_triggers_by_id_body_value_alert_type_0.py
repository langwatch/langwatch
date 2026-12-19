from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.patch_api_triggers_by_id_body_value_alert_type_0_operator import (
    PatchApiTriggersByIdBodyValueAlertType0Operator,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.patch_api_triggers_by_id_body_value_alert_type_0_batch import (
        PatchApiTriggersByIdBodyValueAlertType0Batch,
    )


T = TypeVar("T", bound="PatchApiTriggersByIdBodyValueAlertType0")


@_attrs_define
class PatchApiTriggersByIdBodyValueAlertType0:
    """
    Attributes:
        operator (PatchApiTriggersByIdBodyValueAlertType0Operator): How the value compares to the threshold.
        threshold (float): The line the value is compared to.
        batch (PatchApiTriggersByIdBodyValueAlertType0Batch): Set on an alert that follows a batch-level online
            evaluation: it fires once per settled window, on the window's pass rate, average score or judged count, or when
            the window stopped early (capped, limited or failed). The window replaces timePeriod.
        min_results (int | Unset): When the statement selects a count AS n, a value made of fewer results never fires
            and leaves an open incident as it is. Default: 20.
        cooldown_minutes (int | Unset): Minutes after an incident resolves before the same group can fire again.
            Default: 60.
    """

    operator: PatchApiTriggersByIdBodyValueAlertType0Operator
    threshold: float
    batch: PatchApiTriggersByIdBodyValueAlertType0Batch
    min_results: int | Unset = 20
    cooldown_minutes: int | Unset = 60
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        operator = self.operator.value

        threshold = self.threshold

        batch = self.batch.to_dict()

        min_results = self.min_results

        cooldown_minutes = self.cooldown_minutes

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "operator": operator,
                "threshold": threshold,
                "batch": batch,
            }
        )
        if min_results is not UNSET:
            field_dict["minResults"] = min_results
        if cooldown_minutes is not UNSET:
            field_dict["cooldownMinutes"] = cooldown_minutes

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.patch_api_triggers_by_id_body_value_alert_type_0_batch import (
            PatchApiTriggersByIdBodyValueAlertType0Batch,
        )

        d = dict(src_dict)
        operator = PatchApiTriggersByIdBodyValueAlertType0Operator(d.pop("operator"))

        threshold = d.pop("threshold")

        batch = PatchApiTriggersByIdBodyValueAlertType0Batch.from_dict(d.pop("batch"))

        min_results = d.pop("minResults", UNSET)

        cooldown_minutes = d.pop("cooldownMinutes", UNSET)

        patch_api_triggers_by_id_body_value_alert_type_0 = cls(
            operator=operator,
            threshold=threshold,
            batch=batch,
            min_results=min_results,
            cooldown_minutes=cooldown_minutes,
        )

        patch_api_triggers_by_id_body_value_alert_type_0.additional_properties = d
        return patch_api_triggers_by_id_body_value_alert_type_0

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
