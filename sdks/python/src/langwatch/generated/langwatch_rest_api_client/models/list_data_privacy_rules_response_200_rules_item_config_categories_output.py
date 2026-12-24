from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_output_disposition import (
    ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_output_audience import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputAudience,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutput:
    """
    Attributes:
        disposition (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputDisposition):
        audience (ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputAudience | Unset):
    """

    disposition: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputDisposition
    audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputAudience | Unset = UNSET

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
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories_output_audience import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputAudience,
        )

        d = dict(src_dict)
        disposition = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = ListDataPrivacyRulesResponse200RulesItemConfigCategoriesOutputAudience.from_dict(_audience)

        list_data_privacy_rules_response_200_rules_item_config_categories_output = cls(
            disposition=disposition,
            audience=audience,
        )

        return list_data_privacy_rules_response_200_rules_item_config_categories_output
