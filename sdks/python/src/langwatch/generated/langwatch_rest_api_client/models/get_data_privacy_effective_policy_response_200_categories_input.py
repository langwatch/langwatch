from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_categories_input_disposition import (
    GetDataPrivacyEffectivePolicyResponse200CategoriesInputDisposition,
)

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_categories_input_audience import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesInputAudience,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200CategoriesInput")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200CategoriesInput:
    """
    Attributes:
        disposition (GetDataPrivacyEffectivePolicyResponse200CategoriesInputDisposition):
        audience (GetDataPrivacyEffectivePolicyResponse200CategoriesInputAudience):
    """

    disposition: GetDataPrivacyEffectivePolicyResponse200CategoriesInputDisposition
    audience: GetDataPrivacyEffectivePolicyResponse200CategoriesInputAudience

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
        from ..models.get_data_privacy_effective_policy_response_200_categories_input_audience import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesInputAudience,
        )

        d = dict(src_dict)
        disposition = GetDataPrivacyEffectivePolicyResponse200CategoriesInputDisposition(d.pop("disposition"))

        audience = GetDataPrivacyEffectivePolicyResponse200CategoriesInputAudience.from_dict(d.pop("audience"))

        get_data_privacy_effective_policy_response_200_categories_input = cls(
            disposition=disposition,
            audience=audience,
        )

        return get_data_privacy_effective_policy_response_200_categories_input
