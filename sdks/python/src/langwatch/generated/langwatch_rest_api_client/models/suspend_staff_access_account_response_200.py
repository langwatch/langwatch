from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_changed import SuspendStaffAccessAccountResponse200Changed
    from ..models.suspend_staff_access_account_response_200_suspension import (
        SuspendStaffAccessAccountResponse200Suspension,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200")


@_attrs_define
class SuspendStaffAccessAccountResponse200:
    """
    Attributes:
        suspension (SuspendStaffAccessAccountResponse200Suspension):
        changed (SuspendStaffAccessAccountResponse200Changed):
    """

    suspension: SuspendStaffAccessAccountResponse200Suspension
    changed: SuspendStaffAccessAccountResponse200Changed

    def to_dict(self) -> dict[str, Any]:
        suspension = self.suspension.to_dict()

        changed = self.changed.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "suspension": suspension,
                "changed": changed,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.suspend_staff_access_account_response_200_changed import (
            SuspendStaffAccessAccountResponse200Changed,
        )
        from ..models.suspend_staff_access_account_response_200_suspension import (
            SuspendStaffAccessAccountResponse200Suspension,
        )

        d = dict(src_dict)
        suspension = SuspendStaffAccessAccountResponse200Suspension.from_dict(d.pop("suspension"))

        changed = SuspendStaffAccessAccountResponse200Changed.from_dict(d.pop("changed"))

        suspend_staff_access_account_response_200 = cls(
            suspension=suspension,
            changed=changed,
        )

        return suspend_staff_access_account_response_200
