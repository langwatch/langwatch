from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType1")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType1:
    """
    Attributes:
        user_id (str):
        outcome (Literal['refused']):
        code (str):
        message (str):
    """

    user_id: str
    outcome: Literal["refused"]
    code: str
    message: str

    def to_dict(self) -> dict[str, Any]:
        user_id = self.user_id

        outcome = self.outcome

        code = self.code

        message = self.message

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "userId": user_id,
                "outcome": outcome,
                "code": code,
                "message": message,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        user_id = d.pop("userId")

        outcome = cast(Literal["refused"], d.pop("outcome"))
        if outcome != "refused":
            raise ValueError(f"outcome must match const 'refused', got '{outcome}'")

        code = d.pop("code")

        message = d.pop("message")

        suspend_staff_access_account_response_200_outcomes_item_type_1 = cls(
            user_id=user_id,
            outcome=outcome,
            code=code,
            message=message,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_1
