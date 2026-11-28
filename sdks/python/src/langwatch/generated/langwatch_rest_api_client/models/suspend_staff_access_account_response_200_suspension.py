from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.suspend_staff_access_account_response_200_suspension_failed_steps_item import (
    SuspendStaffAccessAccountResponse200SuspensionFailedStepsItem,
)
from ..models.suspend_staff_access_account_response_200_suspension_status import (
    SuspendStaffAccessAccountResponse200SuspensionStatus,
)

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_suspension_actor_type_0 import (
        SuspendStaffAccessAccountResponse200SuspensionActorType0,
    )
    from ..models.suspend_staff_access_account_response_200_suspension_actor_type_1 import (
        SuspendStaffAccessAccountResponse200SuspensionActorType1,
    )
    from ..models.suspend_staff_access_account_response_200_suspension_counts import (
        SuspendStaffAccessAccountResponse200SuspensionCounts,
    )
    from ..models.suspend_staff_access_account_response_200_suspension_needs_human_item import (
        SuspendStaffAccessAccountResponse200SuspensionNeedsHumanItem,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200Suspension")


@_attrs_define
class SuspendStaffAccessAccountResponse200Suspension:
    """
    Attributes:
        id (str):
        user_id (str):
        user_email (None | str):
        status (SuspendStaffAccessAccountResponse200SuspensionStatus):
        reason (str):
        actor (SuspendStaffAccessAccountResponse200SuspensionActorType0 |
            SuspendStaffAccessAccountResponse200SuspensionActorType1):
        failed_steps (list[SuspendStaffAccessAccountResponse200SuspensionFailedStepsItem]):
        counts (SuspendStaffAccessAccountResponse200SuspensionCounts):
        needs_human (list[SuspendStaffAccessAccountResponse200SuspensionNeedsHumanItem]):
        suspended_at (str):
        lifted_at (None | str):
        lifted_by_user_id (None | str):
        lift_reason (None | str):
    """

    id: str
    user_id: str
    user_email: None | str
    status: SuspendStaffAccessAccountResponse200SuspensionStatus
    reason: str
    actor: (
        SuspendStaffAccessAccountResponse200SuspensionActorType0
        | SuspendStaffAccessAccountResponse200SuspensionActorType1
    )
    failed_steps: list[SuspendStaffAccessAccountResponse200SuspensionFailedStepsItem]
    counts: SuspendStaffAccessAccountResponse200SuspensionCounts
    needs_human: list[SuspendStaffAccessAccountResponse200SuspensionNeedsHumanItem]
    suspended_at: str
    lifted_at: None | str
    lifted_by_user_id: None | str
    lift_reason: None | str

    def to_dict(self) -> dict[str, Any]:
        from ..models.suspend_staff_access_account_response_200_suspension_actor_type_0 import (
            SuspendStaffAccessAccountResponse200SuspensionActorType0,
        )

        id = self.id

        user_id = self.user_id

        user_email: None | str
        user_email = self.user_email

        status = self.status.value

        reason = self.reason

        actor: dict[str, Any]
        if isinstance(self.actor, SuspendStaffAccessAccountResponse200SuspensionActorType0):
            actor = self.actor.to_dict()
        else:
            actor = self.actor.to_dict()

        failed_steps = []
        for failed_steps_item_data in self.failed_steps:
            failed_steps_item = failed_steps_item_data.value
            failed_steps.append(failed_steps_item)

        counts = self.counts.to_dict()

        needs_human = []
        for needs_human_item_data in self.needs_human:
            needs_human_item = needs_human_item_data.to_dict()
            needs_human.append(needs_human_item)

        suspended_at = self.suspended_at

        lifted_at: None | str
        lifted_at = self.lifted_at

        lifted_by_user_id: None | str
        lifted_by_user_id = self.lifted_by_user_id

        lift_reason: None | str
        lift_reason = self.lift_reason

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "userId": user_id,
                "userEmail": user_email,
                "status": status,
                "reason": reason,
                "actor": actor,
                "failedSteps": failed_steps,
                "counts": counts,
                "needsHuman": needs_human,
                "suspendedAt": suspended_at,
                "liftedAt": lifted_at,
                "liftedByUserId": lifted_by_user_id,
                "liftReason": lift_reason,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.suspend_staff_access_account_response_200_suspension_actor_type_0 import (
            SuspendStaffAccessAccountResponse200SuspensionActorType0,
        )
        from ..models.suspend_staff_access_account_response_200_suspension_actor_type_1 import (
            SuspendStaffAccessAccountResponse200SuspensionActorType1,
        )
        from ..models.suspend_staff_access_account_response_200_suspension_counts import (
            SuspendStaffAccessAccountResponse200SuspensionCounts,
        )
        from ..models.suspend_staff_access_account_response_200_suspension_needs_human_item import (
            SuspendStaffAccessAccountResponse200SuspensionNeedsHumanItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        user_id = d.pop("userId")

        def _parse_user_email(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        user_email = _parse_user_email(d.pop("userEmail"))

        status = SuspendStaffAccessAccountResponse200SuspensionStatus(d.pop("status"))

        reason = d.pop("reason")

        def _parse_actor(
            data: object,
        ) -> (
            SuspendStaffAccessAccountResponse200SuspensionActorType0
            | SuspendStaffAccessAccountResponse200SuspensionActorType1
        ):
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                actor_type_0 = SuspendStaffAccessAccountResponse200SuspensionActorType0.from_dict(data)

                return actor_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            actor_type_1 = SuspendStaffAccessAccountResponse200SuspensionActorType1.from_dict(data)

            return actor_type_1

        actor = _parse_actor(d.pop("actor"))

        failed_steps = []
        _failed_steps = d.pop("failedSteps")
        for failed_steps_item_data in _failed_steps:
            failed_steps_item = SuspendStaffAccessAccountResponse200SuspensionFailedStepsItem(failed_steps_item_data)

            failed_steps.append(failed_steps_item)

        counts = SuspendStaffAccessAccountResponse200SuspensionCounts.from_dict(d.pop("counts"))

        needs_human = []
        _needs_human = d.pop("needsHuman")
        for needs_human_item_data in _needs_human:
            needs_human_item = SuspendStaffAccessAccountResponse200SuspensionNeedsHumanItem.from_dict(
                needs_human_item_data
            )

            needs_human.append(needs_human_item)

        suspended_at = d.pop("suspendedAt")

        def _parse_lifted_at(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        lifted_at = _parse_lifted_at(d.pop("liftedAt"))

        def _parse_lifted_by_user_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        lifted_by_user_id = _parse_lifted_by_user_id(d.pop("liftedByUserId"))

        def _parse_lift_reason(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        lift_reason = _parse_lift_reason(d.pop("liftReason"))

        suspend_staff_access_account_response_200_suspension = cls(
            id=id,
            user_id=user_id,
            user_email=user_email,
            status=status,
            reason=reason,
            actor=actor,
            failed_steps=failed_steps,
            counts=counts,
            needs_human=needs_human,
            suspended_at=suspended_at,
            lifted_at=lifted_at,
            lifted_by_user_id=lifted_by_user_id,
            lift_reason=lift_reason,
        )

        return suspend_staff_access_account_response_200_suspension
