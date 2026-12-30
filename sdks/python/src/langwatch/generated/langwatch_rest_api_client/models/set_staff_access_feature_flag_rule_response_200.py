from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="SetStaffAccessFeatureFlagRuleResponse200")


@_attrs_define
class SetStaffAccessFeatureFlagRuleResponse200:
    """
    Attributes:
        flag_key (str):
        enabled (bool):
        organization_ids (list[str]):
        rules_before (int):
        rules_after (int):
    """

    flag_key: str
    enabled: bool
    organization_ids: list[str]
    rules_before: int
    rules_after: int

    def to_dict(self) -> dict[str, Any]:
        flag_key = self.flag_key

        enabled = self.enabled

        organization_ids = self.organization_ids

        rules_before = self.rules_before

        rules_after = self.rules_after

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "flagKey": flag_key,
                "enabled": enabled,
                "organizationIds": organization_ids,
                "rulesBefore": rules_before,
                "rulesAfter": rules_after,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        flag_key = d.pop("flagKey")

        enabled = d.pop("enabled")

        organization_ids = cast(list[str], d.pop("organizationIds"))

        rules_before = d.pop("rulesBefore")

        rules_after = d.pop("rulesAfter")

        set_staff_access_feature_flag_rule_response_200 = cls(
            flag_key=flag_key,
            enabled=enabled,
            organization_ids=organization_ids,
            rules_before=rules_before,
            rules_after=rules_after,
        )

        return set_staff_access_feature_flag_rule_response_200
