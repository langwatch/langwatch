from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_simulation_runs_response_200_runs_item_hooks_setup import (
        GetApiSimulationRunsResponse200RunsItemHooksSetup,
    )
    from ..models.get_api_simulation_runs_response_200_runs_item_hooks_teardown import (
        GetApiSimulationRunsResponse200RunsItemHooksTeardown,
    )


T = TypeVar("T", bound="GetApiSimulationRunsResponse200RunsItemHooks")


@_attrs_define
class GetApiSimulationRunsResponse200RunsItemHooks:
    """What the agent's `setup` and `teardown` hooks did: `status`, `durationMs`, `traceId`, `error`, setup's `state` and
    teardown's `returned` object. Secrets are scrubbed and large values dropped. Absent on a run whose agent declared no
    hooks.

        Attributes:
            setup (GetApiSimulationRunsResponse200RunsItemHooksSetup | Unset):
            teardown (GetApiSimulationRunsResponse200RunsItemHooksTeardown | Unset):
    """

    setup: GetApiSimulationRunsResponse200RunsItemHooksSetup | Unset = UNSET
    teardown: GetApiSimulationRunsResponse200RunsItemHooksTeardown | Unset = UNSET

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
        from ..models.get_api_simulation_runs_response_200_runs_item_hooks_setup import (
            GetApiSimulationRunsResponse200RunsItemHooksSetup,
        )
        from ..models.get_api_simulation_runs_response_200_runs_item_hooks_teardown import (
            GetApiSimulationRunsResponse200RunsItemHooksTeardown,
        )

        d = dict(src_dict)
        _setup = d.pop("setup", UNSET)
        setup: GetApiSimulationRunsResponse200RunsItemHooksSetup | Unset
        if isinstance(_setup, Unset):
            setup = UNSET
        else:
            setup = GetApiSimulationRunsResponse200RunsItemHooksSetup.from_dict(_setup)

        _teardown = d.pop("teardown", UNSET)
        teardown: GetApiSimulationRunsResponse200RunsItemHooksTeardown | Unset
        if isinstance(_teardown, Unset):
            teardown = UNSET
        else:
            teardown = GetApiSimulationRunsResponse200RunsItemHooksTeardown.from_dict(_teardown)

        get_api_simulation_runs_response_200_runs_item_hooks = cls(
            setup=setup,
            teardown=teardown,
        )

        return get_api_simulation_runs_response_200_runs_item_hooks
