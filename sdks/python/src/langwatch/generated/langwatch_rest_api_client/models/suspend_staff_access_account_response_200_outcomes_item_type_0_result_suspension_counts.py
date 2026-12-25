from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts:
    """
    Attributes:
        account_retired (bool):
        memberships (int):
        api_keys (int):
        legacy_project_keys (int):
        virtual_keys (int):
        attributed_virtual_keys (int):
        triggers (int):
        runners (int):
        runners_configured (bool):
    """

    account_retired: bool
    memberships: int
    api_keys: int
    legacy_project_keys: int
    virtual_keys: int
    attributed_virtual_keys: int
    triggers: int
    runners: int
    runners_configured: bool

    def to_dict(self) -> dict[str, Any]:
        account_retired = self.account_retired

        memberships = self.memberships

        api_keys = self.api_keys

        legacy_project_keys = self.legacy_project_keys

        virtual_keys = self.virtual_keys

        attributed_virtual_keys = self.attributed_virtual_keys

        triggers = self.triggers

        runners = self.runners

        runners_configured = self.runners_configured

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "accountRetired": account_retired,
                "memberships": memberships,
                "apiKeys": api_keys,
                "legacyProjectKeys": legacy_project_keys,
                "virtualKeys": virtual_keys,
                "attributedVirtualKeys": attributed_virtual_keys,
                "triggers": triggers,
                "runners": runners,
                "runnersConfigured": runners_configured,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        account_retired = d.pop("accountRetired")

        memberships = d.pop("memberships")

        api_keys = d.pop("apiKeys")

        legacy_project_keys = d.pop("legacyProjectKeys")

        virtual_keys = d.pop("virtualKeys")

        attributed_virtual_keys = d.pop("attributedVirtualKeys")

        triggers = d.pop("triggers")

        runners = d.pop("runners")

        runners_configured = d.pop("runnersConfigured")

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_counts = cls(
            account_retired=account_retired,
            memberships=memberships,
            api_keys=api_keys,
            legacy_project_keys=legacy_project_keys,
            virtual_keys=virtual_keys,
            attributed_virtual_keys=attributed_virtual_keys,
            triggers=triggers,
            runners=runners,
            runners_configured=runners_configured,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_counts
