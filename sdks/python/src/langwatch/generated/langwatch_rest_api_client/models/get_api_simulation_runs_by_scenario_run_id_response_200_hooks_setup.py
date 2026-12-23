from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup_status import (
    GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupStatus,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup_returned import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupReturned,
    )
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup_state import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupState,
    )


T = TypeVar("T", bound="GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup")


@_attrs_define
class GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup:
    """
    Attributes:
        status (GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupStatus):
        duration_ms (float):
        trace_id (str | Unset):
        state (GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupState | Unset):
        returned (GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupReturned | Unset):
        changes (list[str] | Unset):
        state_too_large (bool | Unset):
        returned_too_large (bool | Unset):
        changes_too_large (bool | Unset):
        error (str | Unset):
        refused (bool | Unset):
    """

    status: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupStatus
    duration_ms: float
    trace_id: str | Unset = UNSET
    state: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupState | Unset = UNSET
    returned: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupReturned | Unset = UNSET
    changes: list[str] | Unset = UNSET
    state_too_large: bool | Unset = UNSET
    returned_too_large: bool | Unset = UNSET
    changes_too_large: bool | Unset = UNSET
    error: str | Unset = UNSET
    refused: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        status = self.status.value

        duration_ms = self.duration_ms

        trace_id = self.trace_id

        state: dict[str, Any] | Unset = UNSET
        if not isinstance(self.state, Unset):
            state = self.state.to_dict()

        returned: dict[str, Any] | Unset = UNSET
        if not isinstance(self.returned, Unset):
            returned = self.returned.to_dict()

        changes: list[str] | Unset = UNSET
        if not isinstance(self.changes, Unset):
            changes = self.changes

        state_too_large = self.state_too_large

        returned_too_large = self.returned_too_large

        changes_too_large = self.changes_too_large

        error = self.error

        refused = self.refused

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "status": status,
                "durationMs": duration_ms,
            }
        )
        if trace_id is not UNSET:
            field_dict["traceId"] = trace_id
        if state is not UNSET:
            field_dict["state"] = state
        if returned is not UNSET:
            field_dict["returned"] = returned
        if changes is not UNSET:
            field_dict["changes"] = changes
        if state_too_large is not UNSET:
            field_dict["stateTooLarge"] = state_too_large
        if returned_too_large is not UNSET:
            field_dict["returnedTooLarge"] = returned_too_large
        if changes_too_large is not UNSET:
            field_dict["changesTooLarge"] = changes_too_large
        if error is not UNSET:
            field_dict["error"] = error
        if refused is not UNSET:
            field_dict["refused"] = refused

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup_returned import (
            GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupReturned,
        )
        from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup_state import (
            GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupState,
        )

        d = dict(src_dict)
        status = GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupStatus(d.pop("status"))

        duration_ms = d.pop("durationMs")

        trace_id = d.pop("traceId", UNSET)

        _state = d.pop("state", UNSET)
        state: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupState | Unset
        if isinstance(_state, Unset):
            state = UNSET
        else:
            state = GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupState.from_dict(_state)

        _returned = d.pop("returned", UNSET)
        returned: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupReturned | Unset
        if isinstance(_returned, Unset):
            returned = UNSET
        else:
            returned = GetApiSimulationRunsByScenarioRunIdResponse200HooksSetupReturned.from_dict(_returned)

        changes = cast(list[str], d.pop("changes", UNSET))

        state_too_large = d.pop("stateTooLarge", UNSET)

        returned_too_large = d.pop("returnedTooLarge", UNSET)

        changes_too_large = d.pop("changesTooLarge", UNSET)

        error = d.pop("error", UNSET)

        refused = d.pop("refused", UNSET)

        get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup = cls(
            status=status,
            duration_ms=duration_ms,
            trace_id=trace_id,
            state=state,
            returned=returned,
            changes=changes,
            state_too_large=state_too_large,
            returned_too_large=returned_too_large,
            changes_too_large=changes_too_large,
            error=error,
            refused=refused,
        )

        return get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup
