from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_scenario_events_body_type_9_hooks_calls_item import (
        PostApiScenarioEventsBodyType9HooksCallsItem,
    )
    from ..models.post_api_scenario_events_body_type_9_hooks_setup import PostApiScenarioEventsBodyType9HooksSetup
    from ..models.post_api_scenario_events_body_type_9_hooks_teardown import PostApiScenarioEventsBodyType9HooksTeardown


T = TypeVar("T", bound="PostApiScenarioEventsBodyType9Hooks")


@_attrs_define
class PostApiScenarioEventsBodyType9Hooks:
    """
    Attributes:
        setup (PostApiScenarioEventsBodyType9HooksSetup | Unset):
        teardown (PostApiScenarioEventsBodyType9HooksTeardown | Unset):
        calls (list[PostApiScenarioEventsBodyType9HooksCallsItem] | Unset):
        calls_too_large (bool | Unset):
        turns_roll_back (bool | Unset):
    """

    setup: PostApiScenarioEventsBodyType9HooksSetup | Unset = UNSET
    teardown: PostApiScenarioEventsBodyType9HooksTeardown | Unset = UNSET
    calls: list[PostApiScenarioEventsBodyType9HooksCallsItem] | Unset = UNSET
    calls_too_large: bool | Unset = UNSET
    turns_roll_back: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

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
        field_dict.update(self.additional_properties)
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
        from ..models.post_api_scenario_events_body_type_9_hooks_calls_item import (
            PostApiScenarioEventsBodyType9HooksCallsItem,
        )
        from ..models.post_api_scenario_events_body_type_9_hooks_setup import PostApiScenarioEventsBodyType9HooksSetup
        from ..models.post_api_scenario_events_body_type_9_hooks_teardown import (
            PostApiScenarioEventsBodyType9HooksTeardown,
        )

        d = dict(src_dict)
        _setup = d.pop("setup", UNSET)
        setup: PostApiScenarioEventsBodyType9HooksSetup | Unset
        if isinstance(_setup, Unset):
            setup = UNSET
        else:
            setup = PostApiScenarioEventsBodyType9HooksSetup.from_dict(_setup)

        _teardown = d.pop("teardown", UNSET)
        teardown: PostApiScenarioEventsBodyType9HooksTeardown | Unset
        if isinstance(_teardown, Unset):
            teardown = UNSET
        else:
            teardown = PostApiScenarioEventsBodyType9HooksTeardown.from_dict(_teardown)

        _calls = d.pop("calls", UNSET)
        calls: list[PostApiScenarioEventsBodyType9HooksCallsItem] | Unset = UNSET
        if _calls is not UNSET:
            calls = []
            for calls_item_data in _calls:
                calls_item = PostApiScenarioEventsBodyType9HooksCallsItem.from_dict(calls_item_data)

                calls.append(calls_item)

        calls_too_large = d.pop("callsTooLarge", UNSET)

        turns_roll_back = d.pop("turnsRollBack", UNSET)

        post_api_scenario_events_body_type_9_hooks = cls(
            setup=setup,
            teardown=teardown,
            calls=calls,
            calls_too_large=calls_too_large,
            turns_roll_back=turns_roll_back,
        )

        post_api_scenario_events_body_type_9_hooks.additional_properties = d
        return post_api_scenario_events_body_type_9_hooks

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
