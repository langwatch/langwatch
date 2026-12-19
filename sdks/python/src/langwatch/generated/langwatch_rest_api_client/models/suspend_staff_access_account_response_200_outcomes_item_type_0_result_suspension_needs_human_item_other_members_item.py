from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar(
    "T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem"
)


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItemOtherMembersItem:
    """
    Attributes:
        user_id (str):
        email (None | str):
    """

    user_id: str
    email: None | str

    def to_dict(self) -> dict[str, Any]:
        user_id = self.user_id

        email: None | str
        email = self.email

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "userId": user_id,
                "email": email,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        user_id = d.pop("userId")

        def _parse_email(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        email = _parse_email(d.pop("email"))

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item_other_members_item = cls(
            user_id=user_id,
            email=email,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item_other_members_item
