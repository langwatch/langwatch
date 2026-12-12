from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiScenarioEventsBodyType9HooksCallsItem")


@_attrs_define
class PostApiScenarioEventsBodyType9HooksCallsItem:
    """
    Attributes:
        turn (int):
        changes (list[str]):
        changes_too_large (bool | Unset):
    """

    turn: int
    changes: list[str]
    changes_too_large: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        turn = self.turn

        changes = self.changes

        changes_too_large = self.changes_too_large

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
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

        post_api_scenario_events_body_type_9_hooks_calls_item = cls(
            turn=turn,
            changes=changes,
            changes_too_large=changes_too_large,
        )

        post_api_scenario_events_body_type_9_hooks_calls_item.additional_properties = d
        return post_api_scenario_events_body_type_9_hooks_calls_item

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
