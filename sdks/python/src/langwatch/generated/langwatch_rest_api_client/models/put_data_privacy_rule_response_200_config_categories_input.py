from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_response_200_config_categories_input_disposition import (
    PutDataPrivacyRuleResponse200ConfigCategoriesInputDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_response_200_config_categories_input_audience import (
        PutDataPrivacyRuleResponse200ConfigCategoriesInputAudience,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleResponse200ConfigCategoriesInput")


@_attrs_define
class PutDataPrivacyRuleResponse200ConfigCategoriesInput:
    """
    Attributes:
        disposition (PutDataPrivacyRuleResponse200ConfigCategoriesInputDisposition):
        audience (PutDataPrivacyRuleResponse200ConfigCategoriesInputAudience | Unset):
    """

    disposition: PutDataPrivacyRuleResponse200ConfigCategoriesInputDisposition
    audience: PutDataPrivacyRuleResponse200ConfigCategoriesInputAudience | Unset = UNSET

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
        from ..models.put_data_privacy_rule_response_200_config_categories_input_audience import (
            PutDataPrivacyRuleResponse200ConfigCategoriesInputAudience,
        )

        d = dict(src_dict)
        disposition = PutDataPrivacyRuleResponse200ConfigCategoriesInputDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: PutDataPrivacyRuleResponse200ConfigCategoriesInputAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = PutDataPrivacyRuleResponse200ConfigCategoriesInputAudience.from_dict(_audience)

        put_data_privacy_rule_response_200_config_categories_input = cls(
            disposition=disposition,
            audience=audience,
        )

        return put_data_privacy_rule_response_200_config_categories_input
