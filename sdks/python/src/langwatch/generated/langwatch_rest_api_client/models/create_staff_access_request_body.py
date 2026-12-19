from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..models.create_staff_access_request_body_plus_address_change import CreateStaffAccessRequestBodyPlusAddressChange
from ..models.create_staff_access_request_body_scopes_item import CreateStaffAccessRequestBodyScopesItem
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.create_staff_access_request_body_feature_flag_rule import CreateStaffAccessRequestBodyFeatureFlagRule


T = TypeVar("T", bound="CreateStaffAccessRequestBody")


@_attrs_define
class CreateStaffAccessRequestBody:
    """
    Attributes:
        scopes (list[CreateStaffAccessRequestBodyScopesItem]):
        reason (str):
        code_challenge (str):
        code_challenge_method (Literal['S256']):
        machine (str):
        organization (str | Unset):
        counterpart_organization (str | Unset):
        functions (list[str] | Unset):
        subject_user_ids (list[str] | Unset):
        banned_domains (list[str] | Unset):
        plus_address_domains (list[str] | Unset):
        plus_address_change (CreateStaffAccessRequestBodyPlusAddressChange | Unset):
        lease_minutes (int | Unset):
        feature_flag_rule (CreateStaffAccessRequestBodyFeatureFlagRule | Unset):
    """

    scopes: list[CreateStaffAccessRequestBodyScopesItem]
    reason: str
    code_challenge: str
    code_challenge_method: Literal["S256"]
    machine: str
    organization: str | Unset = UNSET
    counterpart_organization: str | Unset = UNSET
    functions: list[str] | Unset = UNSET
    subject_user_ids: list[str] | Unset = UNSET
    banned_domains: list[str] | Unset = UNSET
    plus_address_domains: list[str] | Unset = UNSET
    plus_address_change: CreateStaffAccessRequestBodyPlusAddressChange | Unset = UNSET
    lease_minutes: int | Unset = UNSET
    feature_flag_rule: CreateStaffAccessRequestBodyFeatureFlagRule | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        scopes = []
        for scopes_item_data in self.scopes:
            scopes_item = scopes_item_data.value
            scopes.append(scopes_item)

        reason = self.reason

        code_challenge = self.code_challenge

        code_challenge_method = self.code_challenge_method

        machine = self.machine

        organization = self.organization

        counterpart_organization = self.counterpart_organization

        functions: list[str] | Unset = UNSET
        if not isinstance(self.functions, Unset):
            functions = self.functions

        subject_user_ids: list[str] | Unset = UNSET
        if not isinstance(self.subject_user_ids, Unset):
            subject_user_ids = self.subject_user_ids

        banned_domains: list[str] | Unset = UNSET
        if not isinstance(self.banned_domains, Unset):
            banned_domains = self.banned_domains

        plus_address_domains: list[str] | Unset = UNSET
        if not isinstance(self.plus_address_domains, Unset):
            plus_address_domains = self.plus_address_domains

        plus_address_change: str | Unset = UNSET
        if not isinstance(self.plus_address_change, Unset):
            plus_address_change = self.plus_address_change.value

        lease_minutes = self.lease_minutes

        feature_flag_rule: dict[str, Any] | Unset = UNSET
        if not isinstance(self.feature_flag_rule, Unset):
            feature_flag_rule = self.feature_flag_rule.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "scopes": scopes,
                "reason": reason,
                "codeChallenge": code_challenge,
                "codeChallengeMethod": code_challenge_method,
                "machine": machine,
            }
        )
        if organization is not UNSET:
            field_dict["organization"] = organization
        if counterpart_organization is not UNSET:
            field_dict["counterpartOrganization"] = counterpart_organization
        if functions is not UNSET:
            field_dict["functions"] = functions
        if subject_user_ids is not UNSET:
            field_dict["subjectUserIds"] = subject_user_ids
        if banned_domains is not UNSET:
            field_dict["bannedDomains"] = banned_domains
        if plus_address_domains is not UNSET:
            field_dict["plusAddressDomains"] = plus_address_domains
        if plus_address_change is not UNSET:
            field_dict["plusAddressChange"] = plus_address_change
        if lease_minutes is not UNSET:
            field_dict["leaseMinutes"] = lease_minutes
        if feature_flag_rule is not UNSET:
            field_dict["featureFlagRule"] = feature_flag_rule

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.create_staff_access_request_body_feature_flag_rule import (
            CreateStaffAccessRequestBodyFeatureFlagRule,
        )

        d = dict(src_dict)
        scopes = []
        _scopes = d.pop("scopes")
        for scopes_item_data in _scopes:
            scopes_item = CreateStaffAccessRequestBodyScopesItem(scopes_item_data)

            scopes.append(scopes_item)

        reason = d.pop("reason")

        code_challenge = d.pop("codeChallenge")

        code_challenge_method = cast(Literal["S256"], d.pop("codeChallengeMethod"))
        if code_challenge_method != "S256":
            raise ValueError(f"codeChallengeMethod must match const 'S256', got '{code_challenge_method}'")

        machine = d.pop("machine")

        organization = d.pop("organization", UNSET)

        counterpart_organization = d.pop("counterpartOrganization", UNSET)

        functions = cast(list[str], d.pop("functions", UNSET))

        subject_user_ids = cast(list[str], d.pop("subjectUserIds", UNSET))

        banned_domains = cast(list[str], d.pop("bannedDomains", UNSET))

        plus_address_domains = cast(list[str], d.pop("plusAddressDomains", UNSET))

        _plus_address_change = d.pop("plusAddressChange", UNSET)
        plus_address_change: CreateStaffAccessRequestBodyPlusAddressChange | Unset
        if isinstance(_plus_address_change, Unset):
            plus_address_change = UNSET
        else:
            plus_address_change = CreateStaffAccessRequestBodyPlusAddressChange(_plus_address_change)

        lease_minutes = d.pop("leaseMinutes", UNSET)

        _feature_flag_rule = d.pop("featureFlagRule", UNSET)
        feature_flag_rule: CreateStaffAccessRequestBodyFeatureFlagRule | Unset
        if isinstance(_feature_flag_rule, Unset):
            feature_flag_rule = UNSET
        else:
            feature_flag_rule = CreateStaffAccessRequestBodyFeatureFlagRule.from_dict(_feature_flag_rule)

        create_staff_access_request_body = cls(
            scopes=scopes,
            reason=reason,
            code_challenge=code_challenge,
            code_challenge_method=code_challenge_method,
            machine=machine,
            organization=organization,
            counterpart_organization=counterpart_organization,
            functions=functions,
            subject_user_ids=subject_user_ids,
            banned_domains=banned_domains,
            plus_address_domains=plus_address_domains,
            plus_address_change=plus_address_change,
            lease_minutes=lease_minutes,
            feature_flag_rule=feature_flag_rule,
        )

        return create_staff_access_request_body
