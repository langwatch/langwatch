from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_categories import (
        GetDataPrivacyEffectivePolicyResponse200Categories,
    )
    from ..models.get_data_privacy_effective_policy_response_200_custom_attributes_item import (
        GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem,
    )
    from ..models.get_data_privacy_effective_policy_response_200_pii import GetDataPrivacyEffectivePolicyResponse200Pii
    from ..models.get_data_privacy_effective_policy_response_200_secrets import (
        GetDataPrivacyEffectivePolicyResponse200Secrets,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200:
    """
    Attributes:
        categories (GetDataPrivacyEffectivePolicyResponse200Categories):
        pii (GetDataPrivacyEffectivePolicyResponse200Pii):
        secrets (GetDataPrivacyEffectivePolicyResponse200Secrets):
        custom_attributes (list[GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem]):
    """

    categories: GetDataPrivacyEffectivePolicyResponse200Categories
    pii: GetDataPrivacyEffectivePolicyResponse200Pii
    secrets: GetDataPrivacyEffectivePolicyResponse200Secrets
    custom_attributes: list[GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem]

    def to_dict(self) -> dict[str, Any]:
        categories = self.categories.to_dict()

        pii = self.pii.to_dict()

        secrets = self.secrets.to_dict()

        custom_attributes = []
        for custom_attributes_item_data in self.custom_attributes:
            custom_attributes_item = custom_attributes_item_data.to_dict()
            custom_attributes.append(custom_attributes_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "categories": categories,
                "pii": pii,
                "secrets": secrets,
                "customAttributes": custom_attributes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_data_privacy_effective_policy_response_200_categories import (
            GetDataPrivacyEffectivePolicyResponse200Categories,
        )
        from ..models.get_data_privacy_effective_policy_response_200_custom_attributes_item import (
            GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem,
        )
        from ..models.get_data_privacy_effective_policy_response_200_pii import (
            GetDataPrivacyEffectivePolicyResponse200Pii,
        )
        from ..models.get_data_privacy_effective_policy_response_200_secrets import (
            GetDataPrivacyEffectivePolicyResponse200Secrets,
        )

        d = dict(src_dict)
        categories = GetDataPrivacyEffectivePolicyResponse200Categories.from_dict(d.pop("categories"))

        pii = GetDataPrivacyEffectivePolicyResponse200Pii.from_dict(d.pop("pii"))

        secrets = GetDataPrivacyEffectivePolicyResponse200Secrets.from_dict(d.pop("secrets"))

        custom_attributes = []
        _custom_attributes = d.pop("customAttributes")
        for custom_attributes_item_data in _custom_attributes:
            custom_attributes_item = GetDataPrivacyEffectivePolicyResponse200CustomAttributesItem.from_dict(
                custom_attributes_item_data
            )

            custom_attributes.append(custom_attributes_item)

        get_data_privacy_effective_policy_response_200 = cls(
            categories=categories,
            pii=pii,
            secrets=secrets,
            custom_attributes=custom_attributes,
        )

        return get_data_privacy_effective_policy_response_200
