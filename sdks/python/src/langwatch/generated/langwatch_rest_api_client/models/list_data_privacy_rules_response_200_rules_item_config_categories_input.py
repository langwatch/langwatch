from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_input_disposition import (
    ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_input_audience import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputAudience,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInput:
    """
    Attributes:
        disposition (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputDisposition):
        audience (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputAudience | Unset):
    """

    disposition: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputDisposition
    audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputAudience | Unset = UNSET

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
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_input_audience import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputAudience,
        )

        d = dict(src_dict)
        disposition = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesInputAudience.from_dict(_audience)

        list_data_privacy_rules_response_200_rules_item_config_categories_input = cls(
            disposition=disposition,
            audience=audience,
        )

        return list_data_privacy_rules_response_200_rules_item_config_categories_input
