from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_body_config_categories_input import PutDataPrivacyRuleBodyConfigCategoriesInput
    from ..models.put_data_privacy_rule_body_config_categories_output import (
        PutDataPrivacyRuleBodyConfigCategoriesOutput,
    )
    from ..models.put_data_privacy_rule_body_config_categories_system import (
        PutDataPrivacyRuleBodyConfigCategoriesSystem,
    )
    from ..models.put_data_privacy_rule_body_config_categories_tools import PutDataPrivacyRuleBodyConfigCategoriesTools


T = TypeVar("T", bound="PutDataPrivacyRuleBodyConfigCategories")


@_attrs_define
class PutDataPrivacyRuleBodyConfigCategories:
    """
    Attributes:
        input_ (PutDataPrivacyRuleBodyConfigCategoriesInput | Unset):
        output (PutDataPrivacyRuleBodyConfigCategoriesOutput | Unset):
        system (PutDataPrivacyRuleBodyConfigCategoriesSystem | Unset):
        tools (PutDataPrivacyRuleBodyConfigCategoriesTools | Unset):
    """

    input_: PutDataPrivacyRuleBodyConfigCategoriesInput | Unset = UNSET
    output: PutDataPrivacyRuleBodyConfigCategoriesOutput | Unset = UNSET
    system: PutDataPrivacyRuleBodyConfigCategoriesSystem | Unset = UNSET
    tools: PutDataPrivacyRuleBodyConfigCategoriesTools | Unset = UNSET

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
        from ..models.put_data_privacy_rule_body_config_categories_input import (
            PutDataPrivacyRuleBodyConfigCategoriesInput,
        )
        from ..models.put_data_privacy_rule_body_config_categories_output import (
            PutDataPrivacyRuleBodyConfigCategoriesOutput,
        )
        from ..models.put_data_privacy_rule_body_config_categories_system import (
            PutDataPrivacyRuleBodyConfigCategoriesSystem,
        )
        from ..models.put_data_privacy_rule_body_config_categories_tools import (
            PutDataPrivacyRuleBodyConfigCategoriesTools,
        )

        d = dict(src_dict)
        _input_ = d.pop("input", UNSET)
        input_: PutDataPrivacyRuleBodyConfigCategoriesInput | Unset
        if isinstance(_input_, Unset):
            input_ = UNSET
        else:
            input_ = PutDataPrivacyRuleBodyConfigCategoriesInput.from_dict(_input_)

        _output = d.pop("output", UNSET)
        output: PutDataPrivacyRuleBodyConfigCategoriesOutput | Unset
        if isinstance(_output, Unset):
            output = UNSET
        else:
            output = PutDataPrivacyRuleBodyConfigCategoriesOutput.from_dict(_output)

        _system = d.pop("system", UNSET)
        system: PutDataPrivacyRuleBodyConfigCategoriesSystem | Unset
        if isinstance(_system, Unset):
            system = UNSET
        else:
            system = PutDataPrivacyRuleBodyConfigCategoriesSystem.from_dict(_system)

        _tools = d.pop("tools", UNSET)
        tools: PutDataPrivacyRuleBodyConfigCategoriesTools | Unset
        if isinstance(_tools, Unset):
            tools = UNSET
        else:
            tools = PutDataPrivacyRuleBodyConfigCategoriesTools.from_dict(_tools)

        put_data_privacy_rule_body_config_categories = cls(
            input_=input_,
            output=output,
            system=system,
            tools=tools,
        )

        return put_data_privacy_rule_body_config_categories
