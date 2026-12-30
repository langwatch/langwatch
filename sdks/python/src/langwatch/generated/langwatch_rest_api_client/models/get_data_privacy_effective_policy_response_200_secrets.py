from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200Secrets")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200Secrets:
    """
    Attributes:
        enabled (bool):
        custom_patterns (list[str]):
    """

    enabled: bool
    custom_patterns: list[str]

    def to_dict(self) -> dict[str, Any]:
        enabled = self.enabled

        custom_patterns = self.custom_patterns

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "enabled": enabled,
                "customPatterns": custom_patterns,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        enabled = d.pop("enabled")

        custom_patterns = cast(list[str], d.pop("customPatterns"))

        get_data_privacy_effective_policy_response_200_secrets = cls(
            enabled=enabled,
            custom_patterns=custom_patterns,
        )

        return get_data_privacy_effective_policy_response_200_secrets
