from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="CreateStaffAccessRequestBodyFeatureFlagRule")


@_attrs_define
class CreateStaffAccessRequestBodyFeatureFlagRule:
    """
    Attributes:
        flag_key (str):
        enabled (bool):
        organization_ids (list[str]):
    """

    flag_key: str
    enabled: bool
    organization_ids: list[str]

    def to_dict(self) -> dict[str, Any]:
        flag_key = self.flag_key

        enabled = self.enabled

        organization_ids = self.organization_ids

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "flagKey": flag_key,
                "enabled": enabled,
                "organizationIds": organization_ids,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        flag_key = d.pop("flagKey")

        enabled = d.pop("enabled")

        organization_ids = cast(list[str], d.pop("organizationIds"))

        create_staff_access_request_body_feature_flag_rule = cls(
            flag_key=flag_key,
            enabled=enabled,
            organization_ids=organization_ids,
        )

        return create_staff_access_request_body_feature_flag_rule
