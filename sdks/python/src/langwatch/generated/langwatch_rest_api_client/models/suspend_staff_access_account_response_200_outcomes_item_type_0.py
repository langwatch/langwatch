from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0Result,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0:
    """
    Attributes:
        user_id (str):
        outcome (Literal['suspended']):
        result (SuspendStaffAccessAccountResponse200OutcomesItemType0Result):
    """

    user_id: str
    outcome: Literal["suspended"]
    result: SuspendStaffAccessAccountResponse200OutcomesItemType0Result

    def to_dict(self) -> dict[str, Any]:
        user_id = self.user_id

        outcome = self.outcome

        result = self.result.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "userId": user_id,
                "outcome": outcome,
                "result": result,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0Result,
        )

        d = dict(src_dict)
        user_id = d.pop("userId")

        outcome = cast(Literal["suspended"], d.pop("outcome"))
        if outcome != "suspended":
            raise ValueError(f"outcome must match const 'suspended', got '{outcome}'")

        result = SuspendStaffAccessAccountResponse200OutcomesItemType0Result.from_dict(d.pop("result"))

        suspend_staff_access_account_response_200_outcomes_item_type_0 = cls(
            user_id=user_id,
            outcome=outcome,
            result=result,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0
