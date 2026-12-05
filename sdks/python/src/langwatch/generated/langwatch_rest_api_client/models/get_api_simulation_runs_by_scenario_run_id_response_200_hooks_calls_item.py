from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem")


@_attrs_define
class GetApiSimulationRunsByScenarioRunIdResponse200HooksCallsItem:
    """
    Attributes:
        turn (int):
        changes (list[str]):
    """

    turn: int
    changes: list[str]

    def to_dict(self) -> dict[str, Any]:
        turn = self.turn

        changes = self.changes

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "turn": turn,
                "changes": changes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        turn = d.pop("turn")

        changes = cast(list[str], d.pop("changes"))

        get_api_simulation_runs_by_scenario_run_id_response_200_hooks_calls_item = cls(
            turn=turn,
            changes=changes,
        )

        return get_api_simulation_runs_by_scenario_run_id_response_200_hooks_calls_item
