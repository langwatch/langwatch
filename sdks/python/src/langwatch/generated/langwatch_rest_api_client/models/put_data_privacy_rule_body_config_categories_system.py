from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_body_config_categories_system_disposition import (
    PutDataPrivacyRuleBodyConfigCategoriesSystemDisposition,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_body_config_categories_system_audience import (
        PutDataPrivacyRuleBodyConfigCategoriesSystemAudience,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleBodyConfigCategoriesSystem")


@_attrs_define
class PutDataPrivacyRuleBodyConfigCategoriesSystem:
    """
    Attributes:
        disposition (PutDataPrivacyRuleBodyConfigCategoriesSystemDisposition):
        audience (PutDataPrivacyRuleBodyConfigCategoriesSystemAudience | Unset):
    """

    disposition: PutDataPrivacyRuleBodyConfigCategoriesSystemDisposition
    audience: PutDataPrivacyRuleBodyConfigCategoriesSystemAudience | Unset = UNSET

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
        from ..models.put_data_privacy_rule_body_config_categories_system_audience import (
            PutDataPrivacyRuleBodyConfigCategoriesSystemAudience,
        )

        d = dict(src_dict)
        disposition = PutDataPrivacyRuleBodyConfigCategoriesSystemDisposition(d.pop("disposition"))

        _audience = d.pop("audience", UNSET)
        audience: PutDataPrivacyRuleBodyConfigCategoriesSystemAudience | Unset
        if isinstance(_audience, Unset):
            audience = UNSET
        else:
            audience = PutDataPrivacyRuleBodyConfigCategoriesSystemAudience.from_dict(_audience)

        put_data_privacy_rule_body_config_categories_system = cls(
            disposition=disposition,
            audience=audience,
        )

        return put_data_privacy_rule_body_config_categories_system
