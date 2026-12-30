from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_0_named import (
    ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0Named,
)

T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0:
    """
    Attributes:
        named (ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0Named):
    """

    named: ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0Named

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
        named = ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0Named(d.pop("named"))

        list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_0 = cls(
            named=named,
        )

        return list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_0
