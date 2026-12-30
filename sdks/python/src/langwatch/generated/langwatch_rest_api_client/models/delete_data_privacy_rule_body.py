from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.delete_data_privacy_rule_body_scope import DeleteDataPrivacyRuleBodyScope


T = TypeVar("T", bound="DeleteDataPrivacyRuleBody")


@_attrs_define
class DeleteDataPrivacyRuleBody:
    """
    Attributes:
        scope (DeleteDataPrivacyRuleBodyScope):
        personal_only (bool | Unset): Selects the personal-only rule at the scope, which applies to personal projects
            only. It is a separate rule from the shared one at the same scope. Only valid for an ORGANIZATION or DEPARTMENT
            scope. Default: False.
    """

    scope: DeleteDataPrivacyRuleBodyScope
    personal_only: bool | Unset = False

    def to_dict(self) -> dict[str, Any]:
        scope = self.scope.to_dict()

        personal_only = self.personal_only

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "scope": scope,
            }
        )
        if personal_only is not UNSET:
            field_dict["personalOnly"] = personal_only

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.delete_data_privacy_rule_body_scope import DeleteDataPrivacyRuleBodyScope

        d = dict(src_dict)
        scope = DeleteDataPrivacyRuleBodyScope.from_dict(d.pop("scope"))

        personal_only = d.pop("personalOnly", UNSET)

        delete_data_privacy_rule_body = cls(
            scope=scope,
            personal_only=personal_only,
        )

        return delete_data_privacy_rule_body
