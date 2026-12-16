from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_body_config_categories import PutDataPrivacyRuleBodyConfigCategories
    from ..models.put_data_privacy_rule_body_config_custom_attributes_item import (
        PutDataPrivacyRuleBodyConfigCustomAttributesItem,
    )
    from ..models.put_data_privacy_rule_body_config_pii import PutDataPrivacyRuleBodyConfigPii
    from ..models.put_data_privacy_rule_body_config_secrets import PutDataPrivacyRuleBodyConfigSecrets


T = TypeVar("T", bound="PutDataPrivacyRuleBodyConfig")


@_attrs_define
class PutDataPrivacyRuleBodyConfig:
    """
    Attributes:
        categories (PutDataPrivacyRuleBodyConfigCategories | Unset):
        pii (PutDataPrivacyRuleBodyConfigPii | Unset):
        secrets (PutDataPrivacyRuleBodyConfigSecrets | Unset):
        custom_attributes (list[PutDataPrivacyRuleBodyConfigCustomAttributesItem] | Unset):
    """

    categories: PutDataPrivacyRuleBodyConfigCategories | Unset = UNSET
    pii: PutDataPrivacyRuleBodyConfigPii | Unset = UNSET
    secrets: PutDataPrivacyRuleBodyConfigSecrets | Unset = UNSET
    custom_attributes: list[PutDataPrivacyRuleBodyConfigCustomAttributesItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        categories: dict[str, Any] | Unset = UNSET
        if not isinstance(self.categories, Unset):
            categories = self.categories.to_dict()

        pii: dict[str, Any] | Unset = UNSET
        if not isinstance(self.pii, Unset):
            pii = self.pii.to_dict()

        secrets: dict[str, Any] | Unset = UNSET
        if not isinstance(self.secrets, Unset):
            secrets = self.secrets.to_dict()

        custom_attributes: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.custom_attributes, Unset):
            custom_attributes = []
            for custom_attributes_item_data in self.custom_attributes:
                custom_attributes_item = custom_attributes_item_data.to_dict()
                custom_attributes.append(custom_attributes_item)

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if categories is not UNSET:
            field_dict["categories"] = categories
        if pii is not UNSET:
            field_dict["pii"] = pii
        if secrets is not UNSET:
            field_dict["secrets"] = secrets
        if custom_attributes is not UNSET:
            field_dict["customAttributes"] = custom_attributes

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_data_privacy_rule_body_config_categories import PutDataPrivacyRuleBodyConfigCategories
        from ..models.put_data_privacy_rule_body_config_custom_attributes_item import (
            PutDataPrivacyRuleBodyConfigCustomAttributesItem,
        )
        from ..models.put_data_privacy_rule_body_config_pii import PutDataPrivacyRuleBodyConfigPii
        from ..models.put_data_privacy_rule_body_config_secrets import PutDataPrivacyRuleBodyConfigSecrets

        d = dict(src_dict)
        _categories = d.pop("categories", UNSET)
        categories: PutDataPrivacyRuleBodyConfigCategories | Unset
        if isinstance(_categories, Unset):
            categories = UNSET
        else:
            categories = PutDataPrivacyRuleBodyConfigCategories.from_dict(_categories)

        _pii = d.pop("pii", UNSET)
        pii: PutDataPrivacyRuleBodyConfigPii | Unset
        if isinstance(_pii, Unset):
            pii = UNSET
        else:
            pii = PutDataPrivacyRuleBodyConfigPii.from_dict(_pii)

        _secrets = d.pop("secrets", UNSET)
        secrets: PutDataPrivacyRuleBodyConfigSecrets | Unset
        if isinstance(_secrets, Unset):
            secrets = UNSET
        else:
            secrets = PutDataPrivacyRuleBodyConfigSecrets.from_dict(_secrets)

        _custom_attributes = d.pop("customAttributes", UNSET)
        custom_attributes: list[PutDataPrivacyRuleBodyConfigCustomAttributesItem] | Unset = UNSET
        if _custom_attributes is not UNSET:
            custom_attributes = []
            for custom_attributes_item_data in _custom_attributes:
                custom_attributes_item = PutDataPrivacyRuleBodyConfigCustomAttributesItem.from_dict(
                    custom_attributes_item_data
                )

                custom_attributes.append(custom_attributes_item)

        put_data_privacy_rule_body_config = cls(
            categories=categories,
            pii=pii,
            secrets=secrets,
            custom_attributes=custom_attributes,
        )

        return put_data_privacy_rule_body_config
