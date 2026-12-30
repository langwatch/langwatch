from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_changed import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultChanged,
    )
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0Result")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0Result:
    """
    Attributes:
        suspension (SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension):
        changed (SuspendStaffAccessAccountResponse200OutcomesItemType0ResultChanged):
    """

    suspension: SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension
    changed: SuspendStaffAccessAccountResponse200OutcomesItemType0ResultChanged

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
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_changed import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultChanged,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension,
        )

        d = dict(src_dict)
        suspension = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension.from_dict(
            d.pop("suspension")
        )

        changed = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultChanged.from_dict(d.pop("changed"))

        suspend_staff_access_account_response_200_outcomes_item_type_0_result = cls(
            suspension=suspension,
            changed=changed,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result
