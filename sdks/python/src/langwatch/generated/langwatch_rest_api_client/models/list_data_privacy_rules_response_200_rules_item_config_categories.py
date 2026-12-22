from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_input import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_output import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_system import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_tools import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCategories")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCategories:
    """
    Attributes:
        input_ (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput | Unset):
        output (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput | Unset):
        system (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem | Unset):
        tools (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools | Unset):
    """

    input_: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput | Unset = UNSET
    output: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput | Unset = UNSET
    system: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem | Unset = UNSET
    tools: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools | Unset = UNSET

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
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_input import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_output import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_system import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_tools import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools,
        )

        d = dict(src_dict)
        _input_ = d.pop("input", UNSET)
        input_: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput | Unset
        if isinstance(_input_, Unset):
            input_ = UNSET
        else:
            input_ = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput.from_dict(_input_)

        _output = d.pop("output", UNSET)
        output: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput | Unset
        if isinstance(_output, Unset):
            output = UNSET
        else:
            output = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput.from_dict(_output)

        _system = d.pop("system", UNSET)
        system: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem | Unset
        if isinstance(_system, Unset):
            system = UNSET
        else:
            system = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem.from_dict(_system)

        _tools = d.pop("tools", UNSET)
        tools: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools | Unset
        if isinstance(_tools, Unset):
            tools = UNSET
        else:
            tools = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools.from_dict(_tools)

        list_data_privacy_rules_response_200_rules_item_config_categories = cls(
            input_=input_,
            output=output,
            system=system,
            tools=tools,
        )

        return list_data_privacy_rules_response_200_rules_item_config_categories
