from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_body_scope_scope_type import PutDataPrivacyRuleBodyScopeScopeType

T = TypeVar("T", bound="PutDataPrivacyRuleBodyScope")


@_attrs_define
class PutDataPrivacyRuleBodyScope:
    """
    Attributes:
        scope_type (PutDataPrivacyRuleBodyScopeScopeType):
        scope_id (str):
    """

    scope_type: PutDataPrivacyRuleBodyScopeScopeType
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
        scope_type = PutDataPrivacyRuleBodyScopeScopeType(d.pop("scopeType"))

        scope_id = d.pop("scopeId")

        put_data_privacy_rule_body_scope = cls(
            scope_type=scope_type,
            scope_id=scope_id,
        )

        return put_data_privacy_rule_body_scope
