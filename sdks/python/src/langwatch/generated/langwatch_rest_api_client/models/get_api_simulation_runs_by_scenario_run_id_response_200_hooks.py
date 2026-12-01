from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup,
    )
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_teardown import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown,
    )


T = TypeVar("T", bound="GetApiSimulationRunsByScenarioRunIdResponse200Hooks")


@_attrs_define
class GetApiSimulationRunsByScenarioRunIdResponse200Hooks:
    """What the agent's `setup` and `teardown` hooks did: `status`, `durationMs`, `traceId`, `error`, setup's `state` and
    teardown's `returned` object. Secrets are scrubbed and large values dropped. Absent on a run whose agent declared no
    hooks.

        Attributes:
            setup (GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup | Unset):
            teardown (GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown | Unset):
    """

    setup: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup | Unset = UNSET
    teardown: GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        setup: dict[str, Any] | Unset = UNSET
        if not isinstance(self.setup, Unset):
            setup = self.setup.to_dict()

        teardown: dict[str, Any] | Unset = UNSET
        if not isinstance(self.teardown, Unset):
            teardown = self.teardown.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if setup is not UNSET:
            field_dict["setup"] = setup
        if teardown is not UNSET:
            field_dict["teardown"] = teardown

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup import (
            GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup,
        )
        from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_teardown import (
            GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown,
        )

        d = dict(src_dict)
        _setup = d.pop("setup", UNSET)
        setup: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup | Unset
        if isinstance(_setup, Unset):
            setup = UNSET
        else:
            setup = GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup.from_dict(_setup)

        _teardown = d.pop("teardown", UNSET)
        teardown: GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown | Unset
        if isinstance(_teardown, Unset):
            teardown = UNSET
        else:
            teardown = GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown.from_dict(_teardown)

        get_api_simulation_runs_by_scenario_run_id_response_200_hooks = cls(
            setup=setup,
            teardown=teardown,
        )

        return get_api_simulation_runs_by_scenario_run_id_response_200_hooks
