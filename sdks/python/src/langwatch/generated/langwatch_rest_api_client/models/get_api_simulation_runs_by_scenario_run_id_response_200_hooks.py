from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_calls_item import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem,
    )
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_setup import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup,
    )
    from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_teardown import (
        GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown,
    )


T = TypeVar("T", bound="GetApiSimulationRunsByScenarioRunIdResponse200Hooks")


@_attrs_define
class GetApiSimulationRunsByScenarioRunIdResponse200Hooks:
    """What the agent's `setup` and `teardown` hooks did. Each records `status`, `durationMs`, `traceId` and `error` (cut
    to 1000 characters). Setup keeps its `state` and teardown its `returned` object. Each keeps the `changes` it
    reported, a list of plain sentences, and `calls` lists the changes a Scenario Connector call block reported, by
    zero-based `turn`. A `state` or `returned` over the size cap is dropped and flagged `stateTooLarge` or
    `returnedTooLarge`, and a hook's or a call's `changes` over a limit are dropped and flagged `changesTooLarge` on
    that hook or call; `calls` past 64 KiB in all are dropped and flagged `callsTooLarge`. `turnsRollBack` marks a red
    team run, whose `calls` cannot be matched to replies by position. `refused` marks a Scenario Connector run refused
    before any block ran. For Scenario Connector agents, known secrets are scrubbed; other agents, such as connected
    agents, store values as the agent returned them. Absent unless a hook ran or a Scenario Connector call block
    reported changes.

        Attributes:
            setup (GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup | Unset):
            teardown (GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown | Unset):
            calls (list[GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem] | Unset):
            calls_too_large (bool | Unset):
            turns_roll_back (bool | Unset):
    """

    setup: GetApiSimulationRunsByScenarioRunIdResponse200HooksSetup | Unset = UNSET
    teardown: GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardown | Unset = UNSET
    calls: list[GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem] | Unset = UNSET
    calls_too_large: bool | Unset = UNSET
    turns_roll_back: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        setup: dict[str, Any] | Unset = UNSET
        if not isinstance(self.setup, Unset):
            setup = self.setup.to_dict()

        teardown: dict[str, Any] | Unset = UNSET
        if not isinstance(self.teardown, Unset):
            teardown = self.teardown.to_dict()

        calls: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.calls, Unset):
            calls = []
            for calls_item_data in self.calls:
                calls_item = calls_item_data.to_dict()
                calls.append(calls_item)

        calls_too_large = self.calls_too_large

        turns_roll_back = self.turns_roll_back

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if setup is not UNSET:
            field_dict["setup"] = setup
        if teardown is not UNSET:
            field_dict["teardown"] = teardown
        if calls is not UNSET:
            field_dict["calls"] = calls
        if calls_too_large is not UNSET:
            field_dict["callsTooLarge"] = calls_too_large
        if turns_roll_back is not UNSET:
            field_dict["turnsRollBack"] = turns_roll_back

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_simulation_runs_by_scenario_run_id_response_200_hooks_calls_item import (
            GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem,
        )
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

        _calls = d.pop("calls", UNSET)
        calls: list[GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem] | Unset = UNSET
        if _calls is not UNSET:
            calls = []
            for calls_item_data in _calls:
                calls_item = GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem.from_dict(calls_item_data)

                calls.append(calls_item)

        calls_too_large = d.pop("callsTooLarge", UNSET)

        turns_roll_back = d.pop("turnsRollBack", UNSET)

        get_api_simulation_runs_by_scenario_run_id_response_200_hooks = cls(
            setup=setup,
            teardown=teardown,
            calls=calls,
            calls_too_large=calls_too_large,
            turns_roll_back=turns_roll_back,
        )

        return get_api_simulation_runs_by_scenario_run_id_response_200_hooks
