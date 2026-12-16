from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_system_disposition import (
    ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_system_audience import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemAudience,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystem:
    """
    Attributes:
        disposition (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemDisposition):
        audience (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemAudience | Unset):
    """

    disposition: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemDisposition
    audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemAudience | Unset = UNSET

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
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_system_audience import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemAudience,
        )

        d = dict(src_dict)
        disposition = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesSystemAudience.from_dict(_audience)

        list_data_privacy_rules_response_200_rules_item_config_categories_system = cls(
            disposition=disposition,
            audience=audience,
        )

        return list_data_privacy_rules_response_200_rules_item_config_categories_system
