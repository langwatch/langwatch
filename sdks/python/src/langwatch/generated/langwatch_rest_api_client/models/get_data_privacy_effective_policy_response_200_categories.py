from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_categories_input import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesInput,
    )
    from ..models.get_data_privacy_effective_policy_response_200_categories_output import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesOutput,
    )
    from ..models.get_data_privacy_effective_policy_response_200_categories_system import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesSystem,
    )
    from ..models.get_data_privacy_effective_policy_response_200_categories_tools import (
        GetDataPrivacyEffectivePolicyResponse200CategoriesTools,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200Categories")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200Categories:
    """
    Attributes:
        input_ (GetDataPrivacyEffectivePolicyResponse200CategoriesInput):
        output (GetDataPrivacyEffectivePolicyResponse200CategoriesOutput):
        system (GetDataPrivacyEffectivePolicyResponse200CategoriesSystem):
        tools (GetDataPrivacyEffectivePolicyResponse200CategoriesTools):
    """

    input_: GetDataPrivacyEffectivePolicyResponse200CategoriesInput
    output: GetDataPrivacyEffectivePolicyResponse200CategoriesOutput
    system: GetDataPrivacyEffectivePolicyResponse200CategoriesSystem
    tools: GetDataPrivacyEffectivePolicyResponse200CategoriesTools

    def to_dict(self) -> dict[str, Any]:
        input_ = self.input_.to_dict()

        output = self.output.to_dict()

        system = self.system.to_dict()

        tools = self.tools.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "input": input_,
                "output": output,
                "system": system,
                "tools": tools,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_data_privacy_effective_policy_response_200_categories_input import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesInput,
        )
        from ..models.get_data_privacy_effective_policy_response_200_categories_output import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesOutput,
        )
        from ..models.get_data_privacy_effective_policy_response_200_categories_system import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesSystem,
        )
        from ..models.get_data_privacy_effective_policy_response_200_categories_tools import (
            GetDataPrivacyEffectivePolicyResponse200CategoriesTools,
        )

        d = dict(src_dict)
        input_ = GetDataPrivacyEffectivePolicyResponse200CategoriesInput.from_dict(d.pop("input"))

        output = GetDataPrivacyEffectivePolicyResponse200CategoriesOutput.from_dict(d.pop("output"))

        system = GetDataPrivacyEffectivePolicyResponse200CategoriesSystem.from_dict(d.pop("system"))

        tools = GetDataPrivacyEffectivePolicyResponse200CategoriesTools.from_dict(d.pop("tools"))

        get_data_privacy_effective_policy_response_200_categories = cls(
            input_=input_,
            output=output,
            system=system,
            tools=tools,
        )

        return get_data_privacy_effective_policy_response_200_categories
