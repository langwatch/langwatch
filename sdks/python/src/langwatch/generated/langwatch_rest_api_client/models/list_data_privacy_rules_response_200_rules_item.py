from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..models.list_data_privacy_rules_response_200_rules_item_scope_type import (
    ListDataPrivacyRulesResponse200RulesItemScopeType,
)

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config import (
        ListDataPrivacyRulesResponse200RulesItemConfig,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItem")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItem:
    """
    Attributes:
        id (str):
        organization_id (str):
        scope_type (ListDataPrivacyRulesResponse200RulesItemScopeType):
        scope_id (str):
        personal_only (bool):
        config (ListDataPrivacyRulesResponse200RulesItemConfig):
        created_at (datetime.datetime):
        updated_at (datetime.datetime):
    """

    id: str
    organization_id: str
    scope_type: ListDataPrivacyRulesResponse200RulesItemScopeType
    scope_id: str
    personal_only: bool
    config: ListDataPrivacyRulesResponse200RulesItemConfig
    created_at: datetime.datetime
    updated_at: datetime.datetime

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        organization_id = self.organization_id

        scope_type = self.scope_type.value

        scope_id = self.scope_id

        personal_only = self.personal_only

        config = self.config.to_dict()

        created_at = self.created_at.isoformat()

        updated_at = self.updated_at.isoformat()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "organizationId": organization_id,
                "scopeType": scope_type,
                "scopeId": scope_id,
                "personalOnly": personal_only,
                "config": config,
                "createdAt": created_at,
                "updatedAt": updated_at,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.list_data_privacy_rules_response_200_rules_item_config import (
            ListDataPrivacyRulesResponse200RulesItemConfig,
        )

        d = dict(src_dict)
        id = d.pop("id")

        organization_id = d.pop("organizationId")

        scope_type = ListDataPrivacyRulesResponse200RulesItemScopeType(d.pop("scopeType"))

        scope_id = d.pop("scopeId")

        personal_only = d.pop("personalOnly")

        config = ListDataPrivacyRulesResponse200RulesItemConfig.from_dict(d.pop("config"))

        created_at = isoparse(d.pop("createdAt"))

        updated_at = isoparse(d.pop("updatedAt"))

        list_data_privacy_rules_response_200_rules_item = cls(
            id=id,
            organization_id=organization_id,
            scope_type=scope_type,
            scope_id=scope_id,
            personal_only=personal_only,
            config=config,
            created_at=created_at,
            updated_at=updated_at,
        )

        return list_data_privacy_rules_response_200_rules_item
