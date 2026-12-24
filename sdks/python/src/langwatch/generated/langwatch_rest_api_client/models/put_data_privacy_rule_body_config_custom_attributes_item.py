from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_body_config_custom_attributes_item_disposition import (
    PutDataPrivacyRuleBodyConfigCustomAttributesItemDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_body_config_custom_attributes_item_audience import (
        PutDataPrivacyRuleBodyConfigCustomAttributesItemAudience,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleBodyConfigCustomAttributesItem")


@_attrs_define
class PutDataPrivacyRuleBodyConfigCustomAttributesItem:
    """
    Attributes:
        pattern (str):
        disposition (PutDataPrivacyRuleBodyConfigCustomAttributesItemDisposition):
        audience (PutDataPrivacyRuleBodyConfigCustomAttributesItemAudience | Unset):
    """

    pattern: str
    disposition: PutDataPrivacyRuleBodyConfigCustomAttributesItemDisposition
    audience: PutDataPrivacyRuleBodyConfigCustomAttributesItemAudience | Unset = UNSET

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
        from ..models.put_data_privacy_rule_body_config_custom_attributes_item_audience import (
            PutDataPrivacyRuleBodyConfigCustomAttributesItemAudience,
        )

        d = dict(src_dict)
        pattern = d.pop("pattern")

        disposition = PutDataPrivacyRuleBodyConfigCustomAttributesItemDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: PutDataPrivacyRuleBodyConfigCustomAttributesItemAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = PutDataPrivacyRuleBodyConfigCustomAttributesItemAudience.from_dict(_audience)

        put_data_privacy_rule_body_config_custom_attributes_item = cls(
            pattern=pattern,
            disposition=disposition,
            audience=audience,
        )

        return put_data_privacy_rule_body_config_custom_attributes_item
