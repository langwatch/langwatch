from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_failed_steps_item import (
    SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionFailedStepsItem,
)
from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_status import (
    SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionStatus,
)

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_0 import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0,
    )
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_1 import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1,
    )
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_2 import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2,
    )
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_counts import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts,
    )
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension")


@_attrs_define
class SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspension:
    """
    Attributes:
        id (str):
        user_id (str):
        user_email (None | str):
        status (SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionStatus):
        reason (str):
        actor (SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0 |
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1 |
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2):
        failed_steps (list[SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionFailedStepsItem]):
        retries (int):
        counts (SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts):
        needs_human (list[SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem]):
        suspended_at (str):
        last_run_at (None | str):
        lifted_at (None | str):
        lifted_by_user_id (None | str):
        lift_reason (None | str):
    """

    id: str
    user_id: str
    user_email: None | str
    status: SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionStatus
    reason: str
    actor: (
        SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0
        | SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1
        | SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2
    )
    failed_steps: list[SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionFailedStepsItem]
    retries: int
    counts: SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts
    needs_human: list[SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem]
    suspended_at: str
    last_run_at: None | str
    lifted_at: None | str
    lifted_by_user_id: None | str
    lift_reason: None | str

    def to_dict(self) -> dict[str, Any]:
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_0 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_1 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1,
        )

        id = self.id

        user_id = self.user_id

        user_email: None | str
        user_email = self.user_email

        status = self.status.value

        reason = self.reason

        actor: dict[str, Any]
        if isinstance(self.actor, SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0):
            actor = self.actor.to_dict()
        elif isinstance(self.actor, SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1):
            actor = self.actor.to_dict()
        else:
            actor = self.actor.to_dict()

        failed_steps = []
        for failed_steps_item_data in self.failed_steps:
            failed_steps_item = failed_steps_item_data.value
            failed_steps.append(failed_steps_item)

        retries = self.retries

        counts = self.counts.to_dict()

        needs_human = []
        for needs_human_item_data in self.needs_human:
            needs_human_item = needs_human_item_data.to_dict()
            needs_human.append(needs_human_item)

        suspended_at = self.suspended_at

        last_run_at: None | str
        last_run_at = self.last_run_at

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
                "retries": retries,
                "counts": counts,
                "needsHuman": needs_human,
                "suspendedAt": suspended_at,
                "lastRunAt": last_run_at,
                "liftedAt": lifted_at,
                "liftedByUserId": lifted_by_user_id,
                "liftReason": lift_reason,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_0 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_1 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_actor_type_2 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_counts import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension_needs_human_item import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        user_id = d.pop("userId")

        def _parse_user_email(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        user_email = _parse_user_email(d.pop("userEmail"))

        status = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionStatus(d.pop("status"))

        reason = d.pop("reason")

        def _parse_actor(
            data: object,
        ) -> (
            SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0
            | SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1
            | SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2
        ):
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                actor_type_0 = (
                    SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType0.from_dict(data)
                )

                return actor_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                actor_type_1 = (
                    SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType1.from_dict(data)
                )

                return actor_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            actor_type_2 = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionActorType2.from_dict(
                data
            )

            return actor_type_2

        actor = _parse_actor(d.pop("actor"))

        failed_steps = []
        _failed_steps = d.pop("failedSteps")
        for failed_steps_item_data in _failed_steps:
            failed_steps_item = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionFailedStepsItem(
                failed_steps_item_data
            )

            failed_steps.append(failed_steps_item)

        retries = d.pop("retries")

        counts = SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionCounts.from_dict(d.pop("counts"))

        needs_human = []
        _needs_human = d.pop("needsHuman")
        for needs_human_item_data in _needs_human:
            needs_human_item = (
                SuspendStaffAccessAccountResponse200OutcomesItemType0ResultSuspensionNeedsHumanItem.from_dict(
                    needs_human_item_data
                )
            )

            needs_human.append(needs_human_item)

        suspended_at = d.pop("suspendedAt")

        def _parse_last_run_at(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        last_run_at = _parse_last_run_at(d.pop("lastRunAt"))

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

        suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension = cls(
            id=id,
            user_id=user_id,
            user_email=user_email,
            status=status,
            reason=reason,
            actor=actor,
            failed_steps=failed_steps,
            retries=retries,
            counts=counts,
            needs_human=needs_human,
            suspended_at=suspended_at,
            last_run_at=last_run_at,
            lifted_at=lifted_at,
            lifted_by_user_id=lifted_by_user_id,
            lift_reason=lift_reason,
        )

        return suspend_staff_access_account_response_200_outcomes_item_type_0_result_suspension
