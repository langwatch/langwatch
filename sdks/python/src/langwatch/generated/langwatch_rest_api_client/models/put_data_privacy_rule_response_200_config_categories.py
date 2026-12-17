from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_response_200_config_categories_input import (
        PutDataPrivacyRuleResponse200ConfigCategoriesInput,
    )
    from ..models.put_data_privacy_rule_response_200_config_categories_output import (
        PutDataPrivacyRuleResponse200ConfigCategoriesOutput,
    )
    from ..models.put_data_privacy_rule_response_200_config_categories_system import (
        PutDataPrivacyRuleResponse200ConfigCategoriesSystem,
    )
    from ..models.put_data_privacy_rule_response_200_config_categories_tools import (
        PutDataPrivacyRuleResponse200ConfigCategoriesTools,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleResponse200ConfigCategories")


@_attrs_define
class PutDataPrivacyRuleResponse200ConfigCategories:
    """
    Attributes:
        input_ (PutDataPrivacyRuleResponse200ConfigCategoriesInput | Unset):
        output (PutDataPrivacyRuleResponse200ConfigCategoriesOutput | Unset):
        system (PutDataPrivacyRuleResponse200ConfigCategoriesSystem | Unset):
        tools (PutDataPrivacyRuleResponse200ConfigCategoriesTools | Unset):
    """

    input_: PutDataPrivacyRuleResponse200ConfigCategoriesInput | Unset = UNSET
    output: PutDataPrivacyRuleResponse200ConfigCategoriesOutput | Unset = UNSET
    system: PutDataPrivacyRuleResponse200ConfigCategoriesSystem | Unset = UNSET
    tools: PutDataPrivacyRuleResponse200ConfigCategoriesTools | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        input_: dict[str, Any] | Unset = UNSET
        if not isinstance(self.input_, Unset):
            input_ = self.input_.to_dict()

        output: dict[str, Any] | Unset = UNSET
        if not isinstance(self.output, Unset):
            output = self.output.to_dict()

        system: dict[str, Any] | Unset = UNSET
        if not isinstance(self.system, Unset):
            system = self.system.to_dict()

        tools: dict[str, Any] | Unset = UNSET
        if not isinstance(self.tools, Unset):
            tools = self.tools.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if input_ is not UNSET:
            field_dict["input"] = input_
        if output is not UNSET:
            field_dict["output"] = output
        if system is not UNSET:
            field_dict["system"] = system
        if tools is not UNSET:
            field_dict["tools"] = tools

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_data_privacy_rule_response_200_config_categories_input import (
            PutDataPrivacyRuleResponse200ConfigCategoriesInput,
        )
        from ..models.put_data_privacy_rule_response_200_config_categories_output import (
            PutDataPrivacyRuleResponse200ConfigCategoriesOutput,
        )
        from ..models.put_data_privacy_rule_response_200_config_categories_system import (
            PutDataPrivacyRuleResponse200ConfigCategoriesSystem,
        )
        from ..models.put_data_privacy_rule_response_200_config_categories_tools import (
            PutDataPrivacyRuleResponse200ConfigCategoriesTools,
        )

        d = dict(src_dict)
        _input_ = d.pop("input", UNSET)
        input_: PutDataPrivacyRuleResponse200ConfigCategoriesInput | Unset
        if isinstance(_input_, Unset):
            input_ = UNSET
        else:
            input_ = PutDataPrivacyRuleResponse200ConfigCategoriesInput.from_dict(_input_)

        _output = d.pop("output", UNSET)
        output: PutDataPrivacyRuleResponse200ConfigCategoriesOutput | Unset
        if isinstance(_output, Unset):
            output = UNSET
        else:
            output = PutDataPrivacyRuleResponse200ConfigCategoriesOutput.from_dict(_output)

        _system = d.pop("system", UNSET)
        system: PutDataPrivacyRuleResponse200ConfigCategoriesSystem | Unset
        if isinstance(_system, Unset):
            system = UNSET
        else:
            system = PutDataPrivacyRuleResponse200ConfigCategoriesSystem.from_dict(_system)

        _tools = d.pop("tools", UNSET)
        tools: PutDataPrivacyRuleResponse200ConfigCategoriesTools | Unset
        if isinstance(_tools, Unset):
            tools = UNSET
        else:
            tools = PutDataPrivacyRuleResponse200ConfigCategoriesTools.from_dict(_tools)

        put_data_privacy_rule_response_200_config_categories = cls(
            input_=input_,
            output=output,
            system=system,
            tools=tools,
        )

        return put_data_privacy_rule_response_200_config_categories
