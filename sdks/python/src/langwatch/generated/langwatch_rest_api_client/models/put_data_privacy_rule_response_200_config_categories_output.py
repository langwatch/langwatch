from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_response_200_config_categories_output_disposition import (
    PutDataPrivacyRuleResponse200ConfigCategoriesOutputDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_response_200_config_categories_output_audience import (
        PutDataPrivacyRuleResponse200ConfigCategoriesOutputAudience,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleResponse200ConfigCategoriesOutput")


@_attrs_define
class PutDataPrivacyRuleResponse200ConfigCategoriesOutput:
    """
    Attributes:
        disposition (PutDataPrivacyRuleResponse200ConfigCategoriesOutputDisposition):
        audience (PutDataPrivacyRuleResponse200ConfigCategoriesOutputAudience | Unset):
    """

    disposition: PutDataPrivacyRuleResponse200ConfigCategoriesOutputDisposition
    audience: PutDataPrivacyRuleResponse200ConfigCategoriesOutputAudience | Unset = UNSET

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
        from ..models.put_data_privacy_rule_response_200_config_categories_output_audience import (
            PutDataPrivacyRuleResponse200ConfigCategoriesOutputAudience,
        )

        d = dict(src_dict)
        disposition = PutDataPrivacyRuleResponse200ConfigCategoriesOutputDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: PutDataPrivacyRuleResponse200ConfigCategoriesOutputAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = PutDataPrivacyRuleResponse200ConfigCategoriesOutputAudience.from_dict(_audience)

        put_data_privacy_rule_response_200_config_categories_output = cls(
            disposition=disposition,
            audience=audience,
        )

        return put_data_privacy_rule_response_200_config_categories_output
