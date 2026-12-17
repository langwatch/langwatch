from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigSecrets")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigSecrets:
    """
    Attributes:
        enabled (bool):
        custom_patterns (list[str] | Unset):
    """

    enabled: bool
    custom_patterns: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        enabled = self.enabled

        custom_patterns: list[str] | Unset = UNSET
        if not isinstance(self.custom_patterns, Unset):
            custom_patterns = self.custom_patterns

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "enabled": enabled,
            }
        )
        if custom_patterns is not UNSET:
            field_dict["customPatterns"] = custom_patterns

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        enabled = d.pop("enabled")

        custom_patterns = cast(list[str], d.pop("customPatterns", UNSET))

        list_data_privacy_rules_response_200_rules_item_config_secrets = cls(
            enabled=enabled,
            custom_patterns=custom_patterns,
        )

        return list_data_privacy_rules_response_200_rules_item_config_secrets
