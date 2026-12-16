from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item_disposition import (
    ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item_audience import (
        ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem:
    """
    Attributes:
        pattern (str):
        disposition (ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemDisposition):
        audience (ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience | Unset):
    """

    pattern: str
    disposition: ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemDisposition
    audience: ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        pattern = self.pattern

        disposition = self.disposition.value

        audience: dict[str, Any] | Unset = UNSET
        if not isinstance(self.audience, Unset):
            audience = self.audience.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "pattern": pattern,
                "disposition": disposition,
            }
        )
        if audience is not UNSET:
            field_dict["audience"] = audience

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item_audience import (
            ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience,
        )

        d = dict(src_dict)
        pattern = d.pop("pattern")

        disposition = ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemDisposition(
            d.pop("disposition")
        )

        _audience = d.pop("audience", UNSET)
        audience: ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience.from_dict(_audience)

        list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item = cls(
            pattern=pattern,
            disposition=disposition,
            audience=audience,
        )

        return list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item
