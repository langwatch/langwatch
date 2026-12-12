from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0:
    """
    Attributes:
        kind (Literal['operator']):
        operator_user_id (str):
    """

    kind: Literal["operator"]
    operator_user_id: str

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        operator_user_id = self.operator_user_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "operatorUserId": operator_user_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["operator"], d.pop("kind"))
        if kind != "operator":
            raise ValueError(f"kind must match const 'operator', got '{kind}'")

        operator_user_id = d.pop("operatorUserId")

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_0 = cls(
            kind=kind,
            operator_user_id=operator_user_id,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_0
