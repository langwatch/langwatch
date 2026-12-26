from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_0_named import (
    PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0Named,
)

T = TypeVar("T", bound="PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0")


@_attrs_define
class PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0:
    """
    Attributes:
        named (PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0Named):
    """

    named: PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0Named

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
        named = PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0Named(d.pop("named"))

        put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_0 = cls(
            named=named,
        )

        return put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_0
