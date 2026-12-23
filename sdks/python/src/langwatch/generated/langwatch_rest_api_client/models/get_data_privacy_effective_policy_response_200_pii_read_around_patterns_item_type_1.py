from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_1_unit import (
    GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1Unit,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1:
    """
    Attributes:
        pattern (str):
        unit (GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1Unit):
        before (int):
        after (int):
        label (str | Unset):
        ignore_case (bool | Unset):
    """

    pattern: str
    unit: GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1Unit
    before: int
    after: int
    label: str | Unset = UNSET
    ignore_case: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        pattern = self.pattern

        unit = self.unit.value

        before = self.before

        after = self.after

        label = self.label

        ignore_case = self.ignore_case

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "pattern": pattern,
                "unit": unit,
                "before": before,
                "after": after,
            }
        )
        if label is not UNSET:
            field_dict["label"] = label
        if ignore_case is not UNSET:
            field_dict["ignoreCase"] = ignore_case

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        pattern = d.pop("pattern")

        unit = GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1Unit(d.pop("unit"))

        before = d.pop("before")

        after = d.pop("after")

        label = d.pop("label", UNSET)

        ignore_case = d.pop("ignoreCase", UNSET)

        get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_1 = cls(
            pattern=pattern,
            unit=unit,
            before=before,
            after=after,
            label=label,
            ignore_case=ignore_case,
        )

        return get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_1
