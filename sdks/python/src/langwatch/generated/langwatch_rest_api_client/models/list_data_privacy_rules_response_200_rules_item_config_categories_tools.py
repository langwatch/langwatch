from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_tools_disposition import (
    ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_tools_audience import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsAudience,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCategoriesTools:
    """
    Attributes:
        disposition (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsDisposition):
        audience (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsAudience | Unset):
    """

    disposition: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsDisposition
    audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsAudience | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        disposition = self.disposition.value

        audience: dict[str, Any] | Unset = UNSET
        if not isinstance(self.audience, Unset):
            audience = self.audience.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "disposition": disposition,
            }
        )
        if audience is not UNSET:
            field_dict["audience"] = audience

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_tools_audience import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsAudience,
        )

        d = dict(src_dict)
        disposition = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesToolsAudience.from_dict(_audience)

        list_data_privacy_rules_response_200_rules_item_config_categories_tools = cls(
            disposition=disposition,
            audience=audience,
        )

        return list_data_privacy_rules_response_200_rules_item_config_categories_tools
