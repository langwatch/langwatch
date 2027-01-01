from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.patch_api_monitors_by_id_response_200_execution_mode import PatchApiMonitorsByIdResponse200ExecutionMode
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.patch_api_monitors_by_id_response_200_end_rule_type_0 import (
        PatchApiMonitorsByIdResponse200EndRuleType0,
    )
    from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0 import (
        PatchApiMonitorsByIdResponse200MatchPlanType0,
    )
    from ..models.patch_api_monitors_by_id_response_200_schedule_type_0 import (
        PatchApiMonitorsByIdResponse200ScheduleType0,
    )
    from ..models.patch_api_monitors_by_id_response_200_warnings_item import PatchApiMonitorsByIdResponse200WarningsItem


T = TypeVar("T", bound="PatchApiMonitorsByIdResponse200")


@_attrs_define
class PatchApiMonitorsByIdResponse200:
    """
    Attributes:
        id (str):
        name (str):
        slug (str):
        check_type (str):
        enabled (bool):
        execution_mode (PatchApiMonitorsByIdResponse200ExecutionMode):
        sample (float):
        level (str):
        evaluator_id (None | str):
        preconditions (Any):
        parameters (Any):
        mappings (Any | None):
        thread_idle_timeout (float | None):
        created_at (str):
        updated_at (str):
        auto_paused_at (None | str): When the monitor paused itself, because its evaluations mostly failed or because
            the privacy settings hide what its query reads; for the second, from around when it stopped judging. Null when
            it did not pause itself.
        auto_paused_reason (None | str): Why the monitor paused itself, in words.
        evaluator_label (None | str): The evaluator deploy label the monitor runs; null runs the latest version.
        created_by_id (None | str): The user who created the monitor, when recorded.
        updated_by_id (None | str): The user who changed the monitor last.
        platform_url (str):
        auto_paused_cause (None | str | Unset): The code of why the monitor paused itself: monitor_query_refused when
            the privacy settings hide what its query reads, else the code of its most common error, such as
            evaluator_free_evals_used_up. Null when it did not pause itself or the cause is not known.
        query (None | str | Unset): The LangWatchQL statement, where the project has the query fields.
        end_rule (None | PatchApiMonitorsByIdResponse200EndRuleType0 | Unset):
        schedule (None | PatchApiMonitorsByIdResponse200ScheduleType0 | Unset):
        daily_cap_usd (float | None | Unset):
        capped_until (None | str | Unset): While in the future, the online evaluation reads as stopped by its daily cap
            or a budget until this time, the next UTC midnight at the latest. It records the last stop and is not a timer:
            the next run or batch window checks the limit again, so a raised budget can end the stop earlier, and a budget
            still spent after this time stops it again.
        match_plan (None | PatchApiMonitorsByIdResponse200MatchPlanType0 | Unset): Which conditions run on the arriving
            trace and which need the conversation or the window.
        warnings (list[PatchApiMonitorsByIdResponse200WarningsItem] | Unset): Present when the model just saved shuts
            down within 30 days. On a prompt, also when it was shut down already.
    """

    id: str
    name: str
    slug: str
    check_type: str
    enabled: bool
    execution_mode: PatchApiMonitorsByIdResponse200ExecutionMode
    sample: float
    level: str
    evaluator_id: None | str
    preconditions: Any
    parameters: Any
    mappings: Any | None
    thread_idle_timeout: float | None
    created_at: str
    updated_at: str
    auto_paused_at: None | str
    auto_paused_reason: None | str
    evaluator_label: None | str
    created_by_id: None | str
    updated_by_id: None | str
    platform_url: str
    auto_paused_cause: None | str | Unset = UNSET
    query: None | str | Unset = UNSET
    end_rule: None | PatchApiMonitorsByIdResponse200EndRuleType0 | Unset = UNSET
    schedule: None | PatchApiMonitorsByIdResponse200ScheduleType0 | Unset = UNSET
    daily_cap_usd: float | None | Unset = UNSET
    capped_until: None | str | Unset = UNSET
    match_plan: None | PatchApiMonitorsByIdResponse200MatchPlanType0 | Unset = UNSET
    warnings: list[PatchApiMonitorsByIdResponse200WarningsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.patch_api_monitors_by_id_response_200_end_rule_type_0 import (
            PatchApiMonitorsByIdResponse200EndRuleType0,
        )
        from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0 import (
            PatchApiMonitorsByIdResponse200MatchPlanType0,
        )
        from ..models.patch_api_monitors_by_id_response_200_schedule_type_0 import (
            PatchApiMonitorsByIdResponse200ScheduleType0,
        )

        id = self.id

        name = self.name

        slug = self.slug

        check_type = self.check_type

        enabled = self.enabled

        execution_mode = self.execution_mode.value

        sample = self.sample

        level = self.level

        evaluator_id: None | str
        evaluator_id = self.evaluator_id

        preconditions = self.preconditions

        parameters = self.parameters

        mappings: Any | None
        mappings = self.mappings

        thread_idle_timeout: float | None
        thread_idle_timeout = self.thread_idle_timeout

        created_at = self.created_at

        updated_at = self.updated_at

        auto_paused_at: None | str
        auto_paused_at = self.auto_paused_at

        auto_paused_reason: None | str
        auto_paused_reason = self.auto_paused_reason

        evaluator_label: None | str
        evaluator_label = self.evaluator_label

        created_by_id: None | str
        created_by_id = self.created_by_id

        updated_by_id: None | str
        updated_by_id = self.updated_by_id

        platform_url = self.platform_url

        auto_paused_cause: None | str | Unset
        if isinstance(self.auto_paused_cause, Unset):
            auto_paused_cause = UNSET
        else:
            auto_paused_cause = self.auto_paused_cause

        query: None | str | Unset
        if isinstance(self.query, Unset):
            query = UNSET
        else:
            query = self.query

        end_rule: dict[str, Any] | None | Unset
        if isinstance(self.end_rule, Unset):
            end_rule = UNSET
        elif isinstance(self.end_rule, PatchApiMonitorsByIdResponse200EndRuleType0):
            end_rule = self.end_rule.to_dict()
        else:
            end_rule = self.end_rule

        schedule: dict[str, Any] | None | Unset
        if isinstance(self.schedule, Unset):
            schedule = UNSET
        elif isinstance(self.schedule, PatchApiMonitorsByIdResponse200ScheduleType0):
            schedule = self.schedule.to_dict()
        else:
            schedule = self.schedule

        daily_cap_usd: float | None | Unset
        if isinstance(self.daily_cap_usd, Unset):
            daily_cap_usd = UNSET
        else:
            daily_cap_usd = self.daily_cap_usd

        capped_until: None | str | Unset
        if isinstance(self.capped_until, Unset):
            capped_until = UNSET
        else:
            capped_until = self.capped_until

        match_plan: dict[str, Any] | None | Unset
        if isinstance(self.match_plan, Unset):
            match_plan = UNSET
        elif isinstance(self.match_plan, PatchApiMonitorsByIdResponse200MatchPlanType0):
            match_plan = self.match_plan.to_dict()
        else:
            match_plan = self.match_plan

        warnings: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.warnings, Unset):
            warnings = []
            for warnings_item_data in self.warnings:
                warnings_item = warnings_item_data.to_dict()
                warnings.append(warnings_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
                "slug": slug,
                "checkType": check_type,
                "enabled": enabled,
                "executionMode": execution_mode,
                "sample": sample,
                "level": level,
                "evaluatorId": evaluator_id,
                "preconditions": preconditions,
                "parameters": parameters,
                "mappings": mappings,
                "threadIdleTimeout": thread_idle_timeout,
                "createdAt": created_at,
                "updatedAt": updated_at,
                "autoPausedAt": auto_paused_at,
                "autoPausedReason": auto_paused_reason,
                "evaluatorLabel": evaluator_label,
                "createdById": created_by_id,
                "updatedById": updated_by_id,
                "platformUrl": platform_url,
            }
        )
        if auto_paused_cause is not UNSET:
            field_dict["autoPausedCause"] = auto_paused_cause
        if query is not UNSET:
            field_dict["query"] = query
        if end_rule is not UNSET:
            field_dict["endRule"] = end_rule
        if schedule is not UNSET:
            field_dict["schedule"] = schedule
        if daily_cap_usd is not UNSET:
            field_dict["dailyCapUsd"] = daily_cap_usd
        if capped_until is not UNSET:
            field_dict["cappedUntil"] = capped_until
        if match_plan is not UNSET:
            field_dict["matchPlan"] = match_plan
        if warnings is not UNSET:
            field_dict["warnings"] = warnings

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.patch_api_monitors_by_id_response_200_end_rule_type_0 import (
            PatchApiMonitorsByIdResponse200EndRuleType0,
        )
        from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0 import (
            PatchApiMonitorsByIdResponse200MatchPlanType0,
        )
        from ..models.patch_api_monitors_by_id_response_200_schedule_type_0 import (
            PatchApiMonitorsByIdResponse200ScheduleType0,
        )
        from ..models.patch_api_monitors_by_id_response_200_warnings_item import (
            PatchApiMonitorsByIdResponse200WarningsItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        slug = d.pop("slug")

        check_type = d.pop("checkType")

        enabled = d.pop("enabled")

        execution_mode = PatchApiMonitorsByIdResponse200ExecutionMode(d.pop("executionMode"))

        sample = d.pop("sample")

        level = d.pop("level")

        def _parse_evaluator_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        evaluator_id = _parse_evaluator_id(d.pop("evaluatorId"))

        preconditions = d.pop("preconditions")

        parameters = d.pop("parameters")

        def _parse_mappings(data: object) -> Any | None:
            if data is None:
                return data
            return cast(Any | None, data)

        mappings = _parse_mappings(d.pop("mappings"))

        def _parse_thread_idle_timeout(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        thread_idle_timeout = _parse_thread_idle_timeout(d.pop("threadIdleTimeout"))

        created_at = d.pop("createdAt")

        updated_at = d.pop("updatedAt")

        def _parse_auto_paused_at(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        auto_paused_at = _parse_auto_paused_at(d.pop("autoPausedAt"))

        def _parse_auto_paused_reason(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        auto_paused_reason = _parse_auto_paused_reason(d.pop("autoPausedReason"))

        def _parse_evaluator_label(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        evaluator_label = _parse_evaluator_label(d.pop("evaluatorLabel"))

        def _parse_created_by_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        created_by_id = _parse_created_by_id(d.pop("createdById"))

        def _parse_updated_by_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        updated_by_id = _parse_updated_by_id(d.pop("updatedById"))

        platform_url = d.pop("platformUrl")

        def _parse_auto_paused_cause(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        auto_paused_cause = _parse_auto_paused_cause(d.pop("autoPausedCause", UNSET))

        def _parse_query(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        query = _parse_query(d.pop("query", UNSET))

        def _parse_end_rule(data: object) -> None | PatchApiMonitorsByIdResponse200EndRuleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                end_rule_type_0 = PatchApiMonitorsByIdResponse200EndRuleType0.from_dict(data)

                return end_rule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PatchApiMonitorsByIdResponse200EndRuleType0 | Unset, data)

        end_rule = _parse_end_rule(d.pop("endRule", UNSET))

        def _parse_schedule(data: object) -> None | PatchApiMonitorsByIdResponse200ScheduleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                schedule_type_0 = PatchApiMonitorsByIdResponse200ScheduleType0.from_dict(data)

                return schedule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PatchApiMonitorsByIdResponse200ScheduleType0 | Unset, data)

        schedule = _parse_schedule(d.pop("schedule", UNSET))

        def _parse_daily_cap_usd(data: object) -> float | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(float | None | Unset, data)

        daily_cap_usd = _parse_daily_cap_usd(d.pop("dailyCapUsd", UNSET))

        def _parse_capped_until(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        capped_until = _parse_capped_until(d.pop("cappedUntil", UNSET))

        def _parse_match_plan(data: object) -> None | PatchApiMonitorsByIdResponse200MatchPlanType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                match_plan_type_0 = PatchApiMonitorsByIdResponse200MatchPlanType0.from_dict(data)

                return match_plan_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PatchApiMonitorsByIdResponse200MatchPlanType0 | Unset, data)

        match_plan = _parse_match_plan(d.pop("matchPlan", UNSET))

        _warnings = d.pop("warnings", UNSET)
        warnings: list[PatchApiMonitorsByIdResponse200WarningsItem] | Unset = UNSET
        if _warnings is not UNSET:
            warnings = []
            for warnings_item_data in _warnings:
                warnings_item = PatchApiMonitorsByIdResponse200WarningsItem.from_dict(warnings_item_data)

                warnings.append(warnings_item)

        patch_api_monitors_by_id_response_200 = cls(
            id=id,
            name=name,
            slug=slug,
            check_type=check_type,
            enabled=enabled,
            execution_mode=execution_mode,
            sample=sample,
            level=level,
            evaluator_id=evaluator_id,
            preconditions=preconditions,
            parameters=parameters,
            mappings=mappings,
            thread_idle_timeout=thread_idle_timeout,
            created_at=created_at,
            updated_at=updated_at,
            auto_paused_at=auto_paused_at,
            auto_paused_reason=auto_paused_reason,
            evaluator_label=evaluator_label,
            created_by_id=created_by_id,
            updated_by_id=updated_by_id,
            platform_url=platform_url,
            auto_paused_cause=auto_paused_cause,
            query=query,
            end_rule=end_rule,
            schedule=schedule,
            daily_cap_usd=daily_cap_usd,
            capped_until=capped_until,
            match_plan=match_plan,
            warnings=warnings,
        )

        return patch_api_monitors_by_id_response_200
