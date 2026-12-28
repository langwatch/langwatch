from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_response_200_config_custom_attributes_item_disposition import (
    PutDataPrivacyRuleResponse200ConfigCustomAttributesItemDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_response_200_config_custom_attributes_item_audience import (
        PutDataPrivacyRuleResponse200ConfigCustomAttributesItemAudience,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleResponse200ConfigCustomAttributesItem")


@_attrs_define
class PutDataPrivacyRuleResponse200ConfigCustomAttributesItem:
    """
    Attributes:
        pattern (str):
        disposition (PutDataPrivacyRuleResponse200ConfigCustomAttributesItemDisposition):
        audience (PutDataPrivacyRuleResponse200ConfigCustomAttributesItemAudience | Unset):
    """

    pattern: str
    disposition: PutDataPrivacyRuleResponse200ConfigCustomAttributesItemDisposition
    audience: PutDataPrivacyRuleResponse200ConfigCustomAttributesItemAudience | Unset = UNSET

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
        from ..models.put_data_privacy_rule_response_200_config_custom_attributes_item_audience import (
            PutDataPrivacyRuleResponse200ConfigCustomAttributesItemAudience,
        )

        d = dict(src_dict)
        pattern = d.pop("pattern")

        disposition = PutDataPrivacyRuleResponse200ConfigCustomAttributesItemDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: PutDataPrivacyRuleResponse200ConfigCustomAttributesItemAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = PutDataPrivacyRuleResponse200ConfigCustomAttributesItemAudience.from_dict(_audience)

        put_data_privacy_rule_response_200_config_custom_attributes_item = cls(
            pattern=pattern,
            disposition=disposition,
            audience=audience,
        )

        return put_data_privacy_rule_response_200_config_custom_attributes_item
