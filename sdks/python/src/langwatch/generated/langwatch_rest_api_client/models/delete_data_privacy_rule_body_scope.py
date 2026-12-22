from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.delete_data_privacy_rule_body_scope_scope_type import DeleteDataPrivacyRuleBodyScopeScopeType

T = TypeVar("T", bound="DeleteDataPrivacyRuleBodyScope")


@_attrs_define
class DeleteDataPrivacyRuleBodyScope:
    """
    Attributes:
        scope_type (DeleteDataPrivacyRuleBodyScopeScopeType):
        scope_id (str):
    """

    scope_type: DeleteDataPrivacyRuleBodyScopeScopeType
    scope_id: str

    def to_dict(self) -> dict[str, Any]:
        scope_type = self.scope_type.value

        scope_id = self.scope_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "scopeType": scope_type,
                "scopeId": scope_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        scope_type = DeleteDataPrivacyRuleBodyScopeScopeType(d.pop("scopeType"))

        scope_id = d.pop("scopeId")

        delete_data_privacy_rule_body_scope = cls(
            scope_type=scope_type,
            scope_id=scope_id,
        )

        return delete_data_privacy_rule_body_scope
