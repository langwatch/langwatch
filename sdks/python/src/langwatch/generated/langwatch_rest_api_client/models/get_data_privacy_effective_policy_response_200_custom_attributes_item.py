from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_custom_attributes_item_disposition import (
    GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemDisposition,
)

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_custom_attributes_item_audience import (
        GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem:
    """
    Attributes:
        pattern (str):
        disposition (GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemDisposition):
        audience (GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience):
    """

    pattern: str
    disposition: GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemDisposition
    audience: GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience

    def to_dict(self) -> dict[str, Any]:
        pattern = self.pattern

        disposition = self.disposition.value

        audience = self.audience.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "pattern": pattern,
                "disposition": disposition,
                "audience": audience,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_data_privacy_effective_policy_response_200_custom_attributes_item_audience import (
            GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience,
        )

        d = dict(src_dict)
        pattern = d.pop("pattern")

        disposition = GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemDisposition(d.pop("disposition"))

        audience = GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience.from_dict(d.pop("audience"))

        get_data_privacy_effective_policy_response_200_custom_attributes_item = cls(
            pattern=pattern,
            disposition=disposition,
            audience=audience,
        )

        return get_data_privacy_effective_policy_response_200_custom_attributes_item
