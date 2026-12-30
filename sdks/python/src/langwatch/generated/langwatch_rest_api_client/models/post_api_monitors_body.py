from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_monitors_body_execution_mode import PostApiMonitorsBodyExecutionMode
from ..models.post_api_monitors_body_level import PostApiMonitorsBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_body_end_rule_type_0 import PostApiMonitorsBodyEndRuleType0
    from ..models.post_api_monitors_body_mappings_type_0 import PostApiMonitorsBodyMappingsType0
    from ..models.post_api_monitors_body_parameters import PostApiMonitorsBodyParameters
    from ..models.post_api_monitors_body_schedule_type_0 import PostApiMonitorsBodyScheduleType0


T = TypeVar("T", bound="PostApiMonitorsBody")


@_attrs_define
class PostApiMonitorsBody:
    """
    Attributes:
        name (str):
        check_type (str):
        enabled (bool | Unset): Send false to save it switched off, so nothing is judged until it is enabled.
        execution_mode (PostApiMonitorsBodyExecutionMode | Unset):  Default:
            PostApiMonitorsBodyExecutionMode.ON_MESSAGE.
        preconditions (list[Any] | Unset):
        parameters (PostApiMonitorsBodyParameters | Unset):
        mappings (None | PostApiMonitorsBodyMappingsType0 | Unset):
        sample (float | Unset):  Default: 1.0.
        evaluator_id (str | Unset):
        level (PostApiMonitorsBodyLevel | Unset): trace, conversation (sent as thread before), or batch. Default:
            PostApiMonitorsBodyLevel.TRACE.
        thread_idle_timeout (int | None | Unset):
        evaluator_label (None | str | Unset): Run the evaluator at this deploy label, such as production; null runs the
            latest.
        query (None | str | Unset): The LangWatchQL statement the online evaluation runs on, with no LIMIT or time
            bounds. Needs release_online_evaluations_editor on the project.
        end_rule (None | PostApiMonitorsBodyEndRuleType0 | Unset): When a conversation ends, at level conversation. A
            queried conversation with neither this nor threadIdleTimeout never ends, so it is never judged: send one, such
            as the endRule GET /api/v1/monitors/defaults?level=conversation answers.
        schedule (None | PostApiMonitorsBodyScheduleType0 | Unset): When a batch runs and over how many days, at level
            batch.
        daily_cap_usd (float | None | Unset): The most the online evaluation spends in a UTC day; null for no cap.
    """

    name: str
    check_type: str
    enabled: bool | Unset = UNSET
    execution_mode: PostApiMonitorsBodyExecutionMode | Unset = PostApiMonitorsBodyExecutionMode.ON_MESSAGE
    preconditions: list[Any] | Unset = UNSET
    parameters: PostApiMonitorsBodyParameters | Unset = UNSET
    mappings: None | PostApiMonitorsBodyMappingsType0 | Unset = UNSET
    sample: float | Unset = 1.0
    evaluator_id: str | Unset = UNSET
    level: PostApiMonitorsBodyLevel | Unset = PostApiMonitorsBodyLevel.TRACE
    thread_idle_timeout: int | None | Unset = UNSET
    evaluator_label: None | str | Unset = UNSET
    query: None | str | Unset = UNSET
    end_rule: None | PostApiMonitorsBodyEndRuleType0 | Unset = UNSET
    schedule: None | PostApiMonitorsBodyScheduleType0 | Unset = UNSET
    daily_cap_usd: float | None | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_monitors_body_end_rule_type_0 import PostApiMonitorsBodyEndRuleType0
        from ..models.post_api_monitors_body_mappings_type_0 import PostApiMonitorsBodyMappingsType0
        from ..models.post_api_monitors_body_schedule_type_0 import PostApiMonitorsBodyScheduleType0

        name = self.name

        check_type = self.check_type

        enabled = self.enabled

        execution_mode: str | Unset = UNSET
        if not isinstance(self.execution_mode, Unset):
            execution_mode = self.execution_mode.value

        preconditions: list[Any] | Unset = UNSET
        if not isinstance(self.preconditions, Unset):
            preconditions = self.preconditions

        parameters: dict[str, Any] | Unset = UNSET
        if not isinstance(self.parameters, Unset):
            parameters = self.parameters.to_dict()

        mappings: dict[str, Any] | None | Unset
        if isinstance(self.mappings, Unset):
            mappings = UNSET
        elif isinstance(self.mappings, PostApiMonitorsBodyMappingsType0):
            mappings = self.mappings.to_dict()
        else:
            mappings = self.mappings

        sample = self.sample

        evaluator_id = self.evaluator_id

        level: str | Unset = UNSET
        if not isinstance(self.level, Unset):
            level = self.level.value

        thread_idle_timeout: int | None | Unset
        if isinstance(self.thread_idle_timeout, Unset):
            thread_idle_timeout = UNSET
        else:
            thread_idle_timeout = self.thread_idle_timeout

        evaluator_label: None | str | Unset
        if isinstance(self.evaluator_label, Unset):
            evaluator_label = UNSET
        else:
            evaluator_label = self.evaluator_label

        query: None | str | Unset
        if isinstance(self.query, Unset):
            query = UNSET
        else:
            query = self.query

        end_rule: dict[str, Any] | None | Unset
        if isinstance(self.end_rule, Unset):
            end_rule = UNSET
        elif isinstance(self.end_rule, PostApiMonitorsBodyEndRuleType0):
            end_rule = self.end_rule.to_dict()
        else:
            end_rule = self.end_rule

        schedule: dict[str, Any] | None | Unset
        if isinstance(self.schedule, Unset):
            schedule = UNSET
        elif isinstance(self.schedule, PostApiMonitorsBodyScheduleType0):
            schedule = self.schedule.to_dict()
        else:
            schedule = self.schedule

        daily_cap_usd: float | None | Unset
        if isinstance(self.daily_cap_usd, Unset):
            daily_cap_usd = UNSET
        else:
            daily_cap_usd = self.daily_cap_usd

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "name": name,
                "checkType": check_type,
            }
        )
        if enabled is not UNSET:
            field_dict["enabled"] = enabled
        if execution_mode is not UNSET:
            field_dict["executionMode"] = execution_mode
        if preconditions is not UNSET:
            field_dict["preconditions"] = preconditions
        if parameters is not UNSET:
            field_dict["parameters"] = parameters
        if mappings is not UNSET:
            field_dict["mappings"] = mappings
        if sample is not UNSET:
            field_dict["sample"] = sample
        if evaluator_id is not UNSET:
            field_dict["evaluatorId"] = evaluator_id
        if level is not UNSET:
            field_dict["level"] = level
        if thread_idle_timeout is not UNSET:
            field_dict["threadIdleTimeout"] = thread_idle_timeout
        if evaluator_label is not UNSET:
            field_dict["evaluatorLabel"] = evaluator_label
        if query is not UNSET:
            field_dict["query"] = query
        if end_rule is not UNSET:
            field_dict["endRule"] = end_rule
        if schedule is not UNSET:
            field_dict["schedule"] = schedule
        if daily_cap_usd is not UNSET:
            field_dict["dailyCapUsd"] = daily_cap_usd

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_body_end_rule_type_0 import PostApiMonitorsBodyEndRuleType0
        from ..models.post_api_monitors_body_mappings_type_0 import PostApiMonitorsBodyMappingsType0
        from ..models.post_api_monitors_body_parameters import PostApiMonitorsBodyParameters
        from ..models.post_api_monitors_body_schedule_type_0 import PostApiMonitorsBodyScheduleType0

        d = dict(src_dict)
        name = d.pop("name")

        check_type = d.pop("checkType")

        enabled = d.pop("enabled", UNSET)

        _execution_mode = d.pop("executionMode", UNSET)
        execution_mode: PostApiMonitorsBodyExecutionMode | Unset
        if isinstance(_execution_mode, Unset):
            execution_mode = UNSET
        else:
            execution_mode = PostApiMonitorsBodyExecutionMode(_execution_mode)

        preconditions = cast(list[Any], d.pop("preconditions", UNSET))

        _parameters = d.pop("parameters", UNSET)
        parameters: PostApiMonitorsBodyParameters | Unset
        if isinstance(_parameters, Unset):
            parameters = UNSET
        else:
            parameters = PostApiMonitorsBodyParameters.from_dict(_parameters)

        def _parse_mappings(data: object) -> None | PostApiMonitorsBodyMappingsType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                mappings_type_0 = PostApiMonitorsBodyMappingsType0.from_dict(data)

                return mappings_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsBodyMappingsType0 | Unset, data)

        mappings = _parse_mappings(d.pop("mappings", UNSET))

        sample = d.pop("sample", UNSET)

        evaluator_id = d.pop("evaluatorId", UNSET)

        _level = d.pop("level", UNSET)
        level: PostApiMonitorsBodyLevel | Unset
        if isinstance(_level, Unset):
            level = UNSET
        else:
            level = PostApiMonitorsBodyLevel(_level)

        def _parse_thread_idle_timeout(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        thread_idle_timeout = _parse_thread_idle_timeout(d.pop("threadIdleTimeout", UNSET))

        def _parse_evaluator_label(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        evaluator_label = _parse_evaluator_label(d.pop("evaluatorLabel", UNSET))

        def _parse_query(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        query = _parse_query(d.pop("query", UNSET))

        def _parse_end_rule(data: object) -> None | PostApiMonitorsBodyEndRuleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                end_rule_type_0 = PostApiMonitorsBodyEndRuleType0.from_dict(data)

                return end_rule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsBodyEndRuleType0 | Unset, data)

        end_rule = _parse_end_rule(d.pop("endRule", UNSET))

        def _parse_schedule(data: object) -> None | PostApiMonitorsBodyScheduleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                schedule_type_0 = PostApiMonitorsBodyScheduleType0.from_dict(data)

                return schedule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsBodyScheduleType0 | Unset, data)

        schedule = _parse_schedule(d.pop("schedule", UNSET))

        def _parse_daily_cap_usd(data: object) -> float | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(float | None | Unset, data)

        daily_cap_usd = _parse_daily_cap_usd(d.pop("dailyCapUsd", UNSET))

        post_api_monitors_body = cls(
            name=name,
            check_type=check_type,
            enabled=enabled,
            execution_mode=execution_mode,
            preconditions=preconditions,
            parameters=parameters,
            mappings=mappings,
            sample=sample,
            evaluator_id=evaluator_id,
            level=level,
            thread_idle_timeout=thread_idle_timeout,
            evaluator_label=evaluator_label,
            query=query,
            end_rule=end_rule,
            schedule=schedule,
            daily_cap_usd=daily_cap_usd,
        )

        post_api_monitors_body.additional_properties = d
        return post_api_monitors_body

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
