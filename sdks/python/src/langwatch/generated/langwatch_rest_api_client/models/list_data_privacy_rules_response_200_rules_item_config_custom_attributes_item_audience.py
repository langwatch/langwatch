from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigCustomAttributesItemAudience:
    """
    Attributes:
        admins (bool | Unset):
        all_members (bool | Unset):
        members (bool | Unset):
        viewers (bool | Unset):
        project_owner (bool | Unset):
        group_ids (list[str] | Unset):
        api_key_ids (list[str] | Unset):
    """

    admins: bool | Unset = UNSET
    all_members: bool | Unset = UNSET
    members: bool | Unset = UNSET
    viewers: bool | Unset = UNSET
    project_owner: bool | Unset = UNSET
    group_ids: list[str] | Unset = UNSET
    api_key_ids: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        admins = self.admins

        all_members = self.all_members

        members = self.members

        viewers = self.viewers

        project_owner = self.project_owner

        group_ids: list[str] | Unset = UNSET
        if not isinstance(self.group_ids, Unset):
            group_ids = self.group_ids

        api_key_ids: list[str] | Unset = UNSET
        if not isinstance(self.api_key_ids, Unset):
            api_key_ids = self.api_key_ids

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if admins is not UNSET:
            field_dict["admins"] = admins
        if all_members is not UNSET:
            field_dict["allMembers"] = all_members
        if members is not UNSET:
            field_dict["members"] = members
        if viewers is not UNSET:
            field_dict["viewers"] = viewers
        if project_owner is not UNSET:
            field_dict["projectOwner"] = project_owner
        if group_ids is not UNSET:
            field_dict["groupIds"] = group_ids
        if api_key_ids is not UNSET:
            field_dict["apiKeyIds"] = api_key_ids

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        admins = d.pop("admins", UNSET)

        all_members = d.pop("allMembers", UNSET)

        members = d.pop("members", UNSET)

        viewers = d.pop("viewers", UNSET)

        project_owner = d.pop("projectOwner", UNSET)

        group_ids = cast(list[str], d.pop("groupIds", UNSET))

        api_key_ids = cast(list[str], d.pop("apiKeyIds", UNSET))

        list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item_audience = cls(
            admins=admins,
            all_members=all_members,
            members=members,
            viewers=viewers,
            project_owner=project_owner,
            group_ids=group_ids,
            api_key_ids=api_key_ids,
        )

        return list_data_privacy_rules_response_200_rules_item_config_custom_attributes_item_audience
