from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_scenario_events_body_type_9_hooks import PostApiScenarioEventsBodyType9Hooks


T = TypeVar("T", bound="PostApiScenarioEventsBodyType9")


@_attrs_define
class PostApiScenarioEventsBodyType9:
    """
    Attributes:
        type_ (Literal['SCENARIO_HOOKS_RECORDED']):
        timestamp (float):
        batch_run_id (str):
        scenario_id (str):
        scenario_run_id (str):
        hooks (PostApiScenarioEventsBodyType9Hooks):
        raw_event (Any | Unset):
        scenario_set_id (str | Unset):  Default: 'default'.
    """

    type_: Literal["SCENARIO_HOOKS_RECORDED"]
    timestamp: float
    batch_run_id: str
    scenario_id: str
    scenario_run_id: str
    hooks: PostApiScenarioEventsBodyType9Hooks
    raw_event: Any | Unset = UNSET
    scenario_set_id: str | Unset = "default"
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        type_ = self.type_

        timestamp = self.timestamp

        batch_run_id = self.batch_run_id

        scenario_id = self.scenario_id

        scenario_run_id = self.scenario_run_id

        hooks = self.hooks.to_dict()

        raw_event = self.raw_event

        scenario_set_id = self.scenario_set_id

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "type": type_,
                "timestamp": timestamp,
                "batchRunId": batch_run_id,
                "scenarioId": scenario_id,
                "scenarioRunId": scenario_run_id,
                "hooks": hooks,
            }
        )
        if raw_event is not UNSET:
            field_dict["rawEvent"] = raw_event
        if scenario_set_id is not UNSET:
            field_dict["scenarioSetId"] = scenario_set_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_scenario_events_body_type_9_hooks import PostApiScenarioEventsBodyType9Hooks

        d = dict(src_dict)
        type_ = cast(Literal["SCENARIO_HOOKS_RECORDED"], d.pop("type"))
        if type_ != "SCENARIO_HOOKS_RECORDED":
            raise ValueError(f"type must match const 'SCENARIO_HOOKS_RECORDED', got '{type_}'")

        timestamp = d.pop("timestamp")

        batch_run_id = d.pop("batchRunId")

        scenario_id = d.pop("scenarioId")

        scenario_run_id = d.pop("scenarioRunId")

        hooks = PostApiScenarioEventsBodyType9Hooks.from_dict(d.pop("hooks"))

        raw_event = d.pop("rawEvent", UNSET)

        scenario_set_id = d.pop("scenarioSetId", UNSET)

        post_api_scenario_events_body_type_9 = cls(
            type_=type_,
            timestamp=timestamp,
            batch_run_id=batch_run_id,
            scenario_id=scenario_id,
            scenario_run_id=scenario_run_id,
            hooks=hooks,
            raw_event=raw_event,
            scenario_set_id=scenario_set_id,
        )

        post_api_scenario_events_body_type_9.additional_properties = d
        return post_api_scenario_events_body_type_9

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
