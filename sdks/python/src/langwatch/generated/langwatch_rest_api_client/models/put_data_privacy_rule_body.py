from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_body_config import PutDataPrivacyRuleBodyConfig
    from ..models.put_data_privacy_rule_body_scope import PutDataPrivacyRuleBodyScope


T = TypeVar("T", bound="PutDataPrivacyRuleBody")


@_attrs_define
class PutDataPrivacyRuleBody:
    """
    Attributes:
        scope (PutDataPrivacyRuleBodyScope):
        config (PutDataPrivacyRuleBodyConfig):
        personal_only (bool | Unset):  Default: False.
    """

    scope: PutDataPrivacyRuleBodyScope
    config: PutDataPrivacyRuleBodyConfig
    personal_only: bool | Unset = False
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        scope = self.scope.to_dict()

        config = self.config.to_dict()

        personal_only = self.personal_only

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "scope": scope,
                "config": config,
            }
        )
        if personal_only is not UNSET:
            field_dict["personalOnly"] = personal_only

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_data_privacy_rule_body_config import PutDataPrivacyRuleBodyConfig
        from ..models.put_data_privacy_rule_body_scope import PutDataPrivacyRuleBodyScope

        d = dict(src_dict)
        scope = PutDataPrivacyRuleBodyScope.from_dict(d.pop("scope"))

        config = PutDataPrivacyRuleBodyConfig.from_dict(d.pop("config"))

        personal_only = d.pop("personalOnly", UNSET)

        put_data_privacy_rule_body = cls(
            scope=scope,
            config=config,
            personal_only=personal_only,
        )

        put_data_privacy_rule_body.additional_properties = d
        return put_data_privacy_rule_body

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
