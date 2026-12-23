from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200CustomAttributesItemAudience:
    """
    Attributes:
        admins (bool):
        all_members (bool):
        members (bool):
        viewers (bool):
        project_owner (bool):
        group_ids (list[str]):
        api_key_ids (list[str]):
    """

    admins: bool
    all_members: bool
    members: bool
    viewers: bool
    project_owner: bool
    group_ids: list[str]
    api_key_ids: list[str]

    def to_dict(self) -> dict[str, Any]:
        admins = self.admins

        all_members = self.all_members

        members = self.members

        viewers = self.viewers

        project_owner = self.project_owner

        group_ids = self.group_ids

        api_key_ids = self.api_key_ids

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "admins": admins,
                "allMembers": all_members,
                "members": members,
                "viewers": viewers,
                "projectOwner": project_owner,
                "groupIds": group_ids,
                "apiKeyIds": api_key_ids,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        admins = d.pop("admins")

        all_members = d.pop("allMembers")

        members = d.pop("members")

        viewers = d.pop("viewers")

        project_owner = d.pop("projectOwner")

        group_ids = cast(list[str], d.pop("groupIds"))

        api_key_ids = cast(list[str], d.pop("apiKeyIds"))

        get_data_privacy_effective_policy_response_200_custom_attributes_item_audience = cls(
            admins=admins,
            all_members=all_members,
            members=members,
            viewers=viewers,
            project_owner=project_owner,
            group_ids=group_ids,
            api_key_ids=api_key_ids,
        )

        return get_data_privacy_effective_policy_response_200_custom_attributes_item_audience
