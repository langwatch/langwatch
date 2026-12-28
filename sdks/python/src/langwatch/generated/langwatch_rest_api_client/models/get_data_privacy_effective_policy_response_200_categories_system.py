from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_categories_system_disposition import (
    GetDataPrivacyEffectivePolicyResponse200CategoriesSystemDisposition,
)

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_categories_system_audience import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesSystemAudience,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200CategoriesSystem")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200CategoriesSystem:
    """
    Attributes:
        disposition (GetDataPrivacyEffectivePolicyResponse200CategoriesSystemDisposition):
        audience (GetDataPrivacyEffectivePolicyResponse200CategoriesSystemAudience):
    """

    disposition: GetDataPrivacyEffectivePolicyResponse200CategoriesSystemDisposition
    audience: GetDataPrivacyEffectivePolicyResponse200CategoriesSystemAudience

    def to_dict(self) -> dict[str, Any]:
        disposition = self.disposition.value

        audience = self.audience.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "disposition": disposition,
                "audience": audience,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_data_privacy_effective_policy_response_200_categories_system_audience import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesSystemAudience,
        )

        d = dict(src_dict)
        disposition = GetDataPrivacyEffectivePolicyResponse200CategoriesSystemDisposition(d.pop("disposition"))

        audience = GetDataPrivacyEffectivePolicyResponse200CategoriesSystemAudience.from_dict(d.pop("audience"))

        get_data_privacy_effective_policy_response_200_categories_system = cls(
            disposition=disposition,
            audience=audience,
        )

        return get_data_privacy_effective_policy_response_200_categories_system
