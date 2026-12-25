from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item_other_members_item import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem:
    """
    Attributes:
        organization_id (str):
        organization_name (str):
        other_active_members (int):
        other_members
            (list[SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem]):
        projects (int):
    """

    organization_id: str
    organization_name: str
    other_active_members: int
    other_members: list[
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem
    ]
    projects: int

    def to_dict(self) -> dict[str, Any]:
        organization_id = self.organization_id

        organization_name = self.organization_name

        other_active_members = self.other_active_members

        other_members = []
        for other_members_item_data in self.other_members:
            other_members_item = other_members_item_data.to_dict()
            other_members.append(other_members_item)

        projects = self.projects

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "organizationId": organization_id,
                "organizationName": organization_name,
                "otherActiveMembers": other_active_members,
                "otherMembers": other_members,
                "projects": projects,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item_other_members_item import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem,
        )

        d = dict(src_dict)
        organization_id = d.pop("organizationId")

        organization_name = d.pop("organizationName")

        other_active_members = d.pop("otherActiveMembers")

        other_members = []
        _other_members = d.pop("otherMembers")
        for other_members_item_data in _other_members:
            other_members_item = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem.from_dict(
                other_members_item_data
            )

            other_members.append(other_members_item)

        projects = d.pop("projects")

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item = cls(
            organization_id=organization_id,
            organization_name=organization_name,
            other_active_members=other_active_members,
            other_members=other_members,
            projects=projects,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item
