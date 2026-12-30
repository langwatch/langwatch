from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_categories import (
        ListDataPrivacyRulesResponse200RulesItemConfigCategories,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item import (
        ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_pii import (
        ListDataPrivacyRulesResponse200RulesItemConfigPii,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_secrets import (
        ListDataPrivacyRulesResponse200RulesItemConfigSecrets,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfig")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfig:
    """
    Attributes:
        categories (ListDataPrivacyRulesResponse200RulesItemConfigCategories | Unset):
        pii (ListDataPrivacyRulesResponse200RulesItemConfigPii | Unset):
        secrets (ListDataPrivacyRulesResponse200RulesItemConfigSecrets | Unset):
        custom_attributes (list[ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem] | Unset):
    """

    categories: ListDataPrivacyRulesResponse200RulesItemConfigCategories | Unset = UNSET
    pii: ListDataPrivacyRulesResponse200RulesItemConfigPii | Unset = UNSET
    secrets: ListDataPrivacyRulesResponse200RulesItemConfigSecrets | Unset = UNSET
    custom_attributes: list[ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem] | Unset = UNSET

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
        from ..models.list_data_privacy_rules_response_200_rules_item_config_categories import (
            ListDataPrivacyRulesResponse200RulesItemConfigCategories,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item import (
            ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii import (
            ListDataPrivacyRulesResponse200RulesItemConfigPii,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_secrets import (
            ListDataPrivacyRulesResponse200RulesItemConfigSecrets,
        )

        d = dict(src_dict)
        _categories = d.pop("categories", UNSET)
        categories: ListDataPrivacyRulesResponse200RulesItemConfigCategories | Unset
        if isinstance(_categories, Unset):
            categories = UNSET
        else:
            categories = ListDataPrivacyRulesResponse200RulesItemConfigCategories.from_dict(_categories)

        _pii = d.pop("pii", UNSET)
        pii: ListDataPrivacyRulesResponse200RulesItemConfigPii | Unset
        if isinstance(_pii, Unset):
            pii = UNSET
        else:
            pii = ListDataPrivacyRulesResponse200RulesItemConfigPii.from_dict(_pii)

        _secrets = d.pop("secrets", UNSET)
        secrets: ListDataPrivacyRulesResponse200RulesItemConfigSecrets | Unset
        if isinstance(_secrets, Unset):
            secrets = UNSET
        else:
            secrets = ListDataPrivacyRulesResponse200RulesItemConfigSecrets.from_dict(_secrets)

        _custom_attributes = d.pop("customAttributes", UNSET)
        custom_attributes: list[ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem] | Unset = UNSET
        if _custom_attributes is not UNSET:
            custom_attributes = []
            for custom_attributes_item_data in _custom_attributes:
                custom_attributes_item = ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItem.from_dict(
                    custom_attributes_item_data
                )

                custom_attributes.append(custom_attributes_item)

        list_data_privacy_rules_response_200_rules_item_config = cls(
            categories=categories,
            pii=pii,
            secrets=secrets,
            custom_attributes=custom_attributes,
        )

        return list_data_privacy_rules_response_200_rules_item_config
