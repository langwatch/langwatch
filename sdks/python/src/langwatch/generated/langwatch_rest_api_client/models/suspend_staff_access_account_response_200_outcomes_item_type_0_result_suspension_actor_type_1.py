from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1:
    """
    Attributes:
        kind (Literal['screening']):
        screening_id (str):
    """

    kind: Literal["screening"]
    screening_id: str

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        screening_id = self.screening_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "screeningId": screening_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["screening"], d.pop("kind"))
        if kind != "screening":
            raise ValueError(f"kind must match const 'screening', got '{kind}'")

        screening_id = d.pop("screeningId")

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_1 = cls(
            kind=kind,
            screening_id=screening_id,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_1
