from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2:
    """
    Attributes:
        kind (Literal['agent']):
        operator_user_id (str):
        requester_id (str):
        requester_name (str):
        request_id (str):
    """

    kind: Literal["agent"]
    operator_user_id: str
    requester_id: str
    requester_name: str
    request_id: str

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        operator_user_id = self.operator_user_id

        requester_id = self.requester_id

        requester_name = self.requester_name

        request_id = self.request_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "operatorUserId": operator_user_id,
                "requesterId": requester_id,
                "requesterName": requester_name,
                "requestId": request_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["agent"], d.pop("kind"))
        if kind != "agent":
            raise ValueError(f"kind must match const 'agent', got '{kind}'")

        operator_user_id = d.pop("operatorUserId")

        requester_id = d.pop("requesterId")

        requester_name = d.pop("requesterName")

        request_id = d.pop("requestId")

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_2 = cls(
            kind=kind,
            operator_user_id=operator_user_id,
            requester_id=requester_id,
            requester_name=requester_name,
            request_id=request_id,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_2
