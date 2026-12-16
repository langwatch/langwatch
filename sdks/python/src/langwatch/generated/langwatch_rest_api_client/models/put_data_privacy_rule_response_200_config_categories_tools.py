from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_response_200_config_categories_tools_disposition import (
    PutDataPrivacyRuleResponse200ConfigCategoriesToolsDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_response_200_config_categories_tools_audience import (
        PutDataPrivacyRuleResponse200ConfigCategoriesToolsAudience,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleResponse200ConfigCategoriesTools")


@_attrs_define
class PutDataPrivacyRuleResponse200ConfigCategoriesTools:
    """
    Attributes:
        disposition (PutDataPrivacyRuleResponse200ConfigCategoriesToolsDisposition):
        audience (PutDataPrivacyRuleResponse200ConfigCategoriesToolsAudience | Unset):
    """

    disposition: PutDataPrivacyRuleResponse200ConfigCategoriesToolsDisposition
    audience: PutDataPrivacyRuleResponse200ConfigCategoriesToolsAudience | Unset = UNSET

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
        from ..models.put_data_privacy_rule_response_200_config_categories_tools_audience import (
            PutDataPrivacyRuleResponse200ConfigCategoriesToolsAudience,
        )

        d = dict(src_dict)
        disposition = PutDataPrivacyRuleResponse200ConfigCategoriesToolsDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: PutDataPrivacyRuleResponse200ConfigCategoriesToolsAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = PutDataPrivacyRuleResponse200ConfigCategoriesToolsAudience.from_dict(_audience)

        put_data_privacy_rule_response_200_config_categories_tools = cls(
            disposition=disposition,
            audience=audience,
        )

        return put_data_privacy_rule_response_200_config_categories_tools
