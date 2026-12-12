from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem")


@_attrs_define
class GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem:
    """
    Attributes:
        turn (int):
        changes (list[str]):
        changes_too_large (bool | Unset):
    """

    turn: int
    changes: list[str]
    changes_too_large: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        turn = self.turn

        changes = self.changes

        changes_too_large = self.changes_too_large

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "turn": turn,
                "changes": changes,
            }
        )
        if changes_too_large is not UNSET:
            field_dict["changesTooLarge"] = changes_too_large

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        turn = d.pop("turn")

        changes = cast(list[str], d.pop("changes"))

        changes_too_large = d.pop("changesTooLarge", UNSET)

        get_api_simulation_runs_by_scenario_run_id_response_200_hooks_calls_item = cls(
            turn=turn,
            changes=changes,
            changes_too_large=changes_too_large,
        )

        return get_api_simulation_runs_by_scenario_run_id_response_200_hooks_calls_item
