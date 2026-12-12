from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_scenario_events_body_type_9_hooks_setup_status import (
    PostApiScenarioEventsBodyType9HooksSetupStatus,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_scenario_events_body_type_9_hooks_setup_returned import (
        PostApiScenarioEventsBodyType9HooksSetupReturned,
    )
    from ..models.post_api_scenario_events_body_type_9_hooks_setup_state import (
        PostApiScenarioEventsBodyType9HooksSetupState,
    )


T = TypeVar("T", bound="PostApiScenarioEventsBodyType9HooksSetup")


@_attrs_define
class PostApiScenarioEventsBodyType9HooksSetup:
    """
    Attributes:
        status (PostApiScenarioEventsBodyType9HooksSetupStatus):
        duration_ms (float):
        trace_id (str | Unset):
        state (PostApiScenarioEventsBodyType9HooksSetupState | Unset):
        returned (PostApiScenarioEventsBodyType9HooksSetupReturned | Unset):
        changes (list[str] | Unset):
        state_too_large (bool | Unset):
        returned_too_large (bool | Unset):
        changes_too_large (bool | Unset):
        error (str | Unset):
        refused (bool | Unset):
    """

    status: PostApiScenarioEventsBodyType9HooksSetupStatus
    duration_ms: float
    trace_id: str | Unset = UNSET
    state: PostApiScenarioEventsBodyType9HooksSetupState | Unset = UNSET
    returned: PostApiScenarioEventsBodyType9HooksSetupReturned | Unset = UNSET
    changes: list[str] | Unset = UNSET
    state_too_large: bool | Unset = UNSET
    returned_too_large: bool | Unset = UNSET
    changes_too_large: bool | Unset = UNSET
    error: str | Unset = UNSET
    refused: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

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
        field_dict.update(self.additional_properties)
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
        from ..models.post_api_scenario_events_body_type_9_hooks_setup_returned import (
            PostApiScenarioEventsBodyType9HooksSetupReturned,
        )
        from ..models.post_api_scenario_events_body_type_9_hooks_setup_state import (
            PostApiScenarioEventsBodyType9HooksSetupState,
        )

        d = dict(src_dict)
        status = PostApiScenarioEventsBodyType9HooksSetupStatus(d.pop("status"))

        duration_ms = d.pop("durationMs")

        trace_id = d.pop("traceId", UNSET)

        _state = d.pop("state", UNSET)
        state: PostApiScenarioEventsBodyType9HooksSetupState | Unset
        if isinstance(_state, Unset):
            state = UNSET
        else:
            state = PostApiScenarioEventsBodyType9HooksSetupState.from_dict(_state)

        _returned = d.pop("returned", UNSET)
        returned: PostApiScenarioEventsBodyType9HooksSetupReturned | Unset
        if isinstance(_returned, Unset):
            returned = UNSET
        else:
            returned = PostApiScenarioEventsBodyType9HooksSetupReturned.from_dict(_returned)

        changes = cast(list[str], d.pop("changes", UNSET))

        state_too_large = d.pop("stateTooLarge", UNSET)

        returned_too_large = d.pop("returnedTooLarge", UNSET)

        changes_too_large = d.pop("changesTooLarge", UNSET)

        error = d.pop("error", UNSET)

        refused = d.pop("refused", UNSET)

        post_api_scenario_events_body_type_9_hooks_setup = cls(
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

        post_api_scenario_events_body_type_9_hooks_setup.additional_properties = d
        return post_api_scenario_events_body_type_9_hooks_setup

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
