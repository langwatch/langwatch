from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_categories_output_disposition import (
    GetDataPrivacyEffectivePolicyResponse200CategoriesOutputDisposition,
)

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_categories_output_audience import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesOutputAudience,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200CategoriesOutput")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200CategoriesOutput:
    """
    Attributes:
        disposition (GetDataPrivacyEffectivePolicyResponse200CategoriesOutputDisposition):
        audience (GetDataPrivacyEffectivePolicyResponse200CategoriesOutputAudience):
    """

    disposition: GetDataPrivacyEffectivePolicyResponse200CategoriesOutputDisposition
    audience: GetDataPrivacyEffectivePolicyResponse200CategoriesOutputAudience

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
        from ..models.get_data_privacy_effective_policy_response_200_categories_output_audience import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesOutputAudience,
        )

        d = dict(src_dict)
        disposition = GetDataPrivacyEffectivePolicyResponse200CategoriesOutputDisposition(d.pop("disposition"))

        audience = GetDataPrivacyEffectivePolicyResponse200CategoriesOutputAudience.from_dict(d.pop("audience"))

        get_data_privacy_effective_policy_response_200_categories_output = cls(
            disposition=disposition,
            audience=audience,
        )

        return get_data_privacy_effective_policy_response_200_categories_output
