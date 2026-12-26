from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_0_named import (
    GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0Named,
)

T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0:
    """
    Attributes:
        named (GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0Named):
    """

    named: GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0Named

    def to_dict(self) -> dict[str, Any]:
        named = self.named.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "named": named,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        named = GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0Named(d.pop("named"))

        get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_0 = cls(
            named=named,
        )

        return get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_0
