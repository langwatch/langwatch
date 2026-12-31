from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_backtest_body_level import PostApiMonitorsBacktestBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_backtest_body_evaluator import PostApiMonitorsBacktestBodyEvaluator
    from ..models.post_api_monitors_backtest_body_preconditions_item import PostApiMonitorsBacktestBodyPreconditionsItem
    from ..models.post_api_monitors_backtest_body_schedule_type_0 import PostApiMonitorsBacktestBodyScheduleType0
    from ..models.post_api_monitors_backtest_body_window_type_0 import PostApiMonitorsBacktestBodyWindowType0
    from ..models.post_api_monitors_backtest_body_window_type_1 import PostApiMonitorsBacktestBodyWindowType1


T = TypeVar("T", bound="PostApiMonitorsBacktestBody")


@_attrs_define
class PostApiMonitorsBacktestBody:
    """
    Attributes:
        monitor_id (str | Unset): A saved online evaluation, as GET /api/v1/monitors lists it. The other fields change
            what is tested; nothing is saved.
        query (str | Unset): The LangWatchQL query that picks the traces; its aliased selections are the evaluator's
            variables. Needed without monitorId.
        level (PostApiMonitorsBacktestBodyLevel | Unset): What one result is about: trace, conversation or batch.
            Default: trace.
        schedule (None | PostApiMonitorsBacktestBodyScheduleType0 | Unset): At batch level, the schedule whose latest
            closed window is read. Default: the last day.
        preconditions (list[PostApiMonitorsBacktestBodyPreconditionsItem] | Unset): Conditions a matched trace must also
            meet, as POST /api/v1/monitors takes them.
        evaluator_id (str | Unset): A saved evaluator, in place of the online evaluation's own.
        evaluator_label (str | Unset): The evaluator's deploy label to run. Default: its latest version.
        evaluator_version (int | Unset): The evaluator's version to run, in place of a label.
        evaluator (PostApiMonitorsBacktestBodyEvaluator | Unset): An evaluator that is not saved, in place of
            evaluatorId.
        trace_ids (list[str] | Unset): Judge these traces of the preview in place of the latest matches. One the query
            does not match is left out.
        conversation_ids (list[str] | Unset): At conversation level, the conversations of the traces in traceIds.
        limit_usd (float | Unset): The spending limit of this request, in USD. Needed for every evaluator that can cost
            money. No judge call starts once the calls made and running are expected to go over it. A call can cost more
            than its estimate, and the first call on a dataset or on rows you send has no estimate, so the total can end
            above the limit. It cannot stop calls whose cost LangWatch cannot read, such as a workflow's, custom code's, the
            organization's own decision model's or a model's with no known price: there the number of rows is the only cap.
        limit (int | Unset): How many past traces to judge, newest first, 1 to 50. Not read with traceIds, which are all
            judged. Default: 20.
        window (PostApiMonitorsBacktestBodyWindowType0 | PostApiMonitorsBacktestBodyWindowType1 | Unset): The last days,
            or from and to as ISO 8601 instants, 90 days at most. Default: the last 7 days.
    """

    monitor_id: str | Unset = UNSET
    query: str | Unset = UNSET
    level: PostApiMonitorsBacktestBodyLevel | Unset = UNSET
    schedule: None | PostApiMonitorsBacktestBodyScheduleType0 | Unset = UNSET
    preconditions: list[PostApiMonitorsBacktestBodyPreconditionsItem] | Unset = UNSET
    evaluator_id: str | Unset = UNSET
    evaluator_label: str | Unset = UNSET
    evaluator_version: int | Unset = UNSET
    evaluator: PostApiMonitorsBacktestBodyEvaluator | Unset = UNSET
    trace_ids: list[str] | Unset = UNSET
    conversation_ids: list[str] | Unset = UNSET
    limit_usd: float | Unset = UNSET
    limit: int | Unset = 20
    window: PostApiMonitorsBacktestBodyWindowType0 | PostApiMonitorsBacktestBodyWindowType1 | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_monitors_backtest_body_schedule_type_0 import PostApiMonitorsBacktestBodyScheduleType0
        from ..models.post_api_monitors_backtest_body_window_type_0 import PostApiMonitorsBacktestBodyWindowType0

        monitor_id = self.monitor_id

        query = self.query

        level: str | Unset = UNSET
        if not isinstance(self.level, Unset):
            level = self.level.value

        schedule: dict[str, Any] | None | Unset
        if isinstance(self.schedule, Unset):
            schedule = UNSET
        elif isinstance(self.schedule, PostApiMonitorsBacktestBodyScheduleType0):
            schedule = self.schedule.to_dict()
        else:
            schedule = self.schedule

        preconditions: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.preconditions, Unset):
            preconditions = []
            for preconditions_item_data in self.preconditions:
                preconditions_item = preconditions_item_data.to_dict()
                preconditions.append(preconditions_item)

        evaluator_id = self.evaluator_id

        evaluator_label = self.evaluator_label

        evaluator_version = self.evaluator_version

        evaluator: dict[str, Any] | Unset = UNSET
        if not isinstance(self.evaluator, Unset):
            evaluator = self.evaluator.to_dict()

        trace_ids: list[str] | Unset = UNSET
        if not isinstance(self.trace_ids, Unset):
            trace_ids = self.trace_ids

        conversation_ids: list[str] | Unset = UNSET
        if not isinstance(self.conversation_ids, Unset):
            conversation_ids = self.conversation_ids

        limit_usd = self.limit_usd

        limit = self.limit

        window: dict[str, Any] | Unset
        if isinstance(self.window, Unset):
            window = UNSET
        elif isinstance(self.window, PostApiMonitorsBacktestBodyWindowType0):
            window = self.window.to_dict()
        else:
            window = self.window.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if monitor_id is not UNSET:
            field_dict["monitorId"] = monitor_id
        if query is not UNSET:
            field_dict["query"] = query
        if level is not UNSET:
            field_dict["level"] = level
        if schedule is not UNSET:
            field_dict["schedule"] = schedule
        if preconditions is not UNSET:
            field_dict["preconditions"] = preconditions
        if evaluator_id is not UNSET:
            field_dict["evaluatorId"] = evaluator_id
        if evaluator_label is not UNSET:
            field_dict["evaluatorLabel"] = evaluator_label
        if evaluator_version is not UNSET:
            field_dict["evaluatorVersion"] = evaluator_version
        if evaluator is not UNSET:
            field_dict["evaluator"] = evaluator
        if trace_ids is not UNSET:
            field_dict["traceIds"] = trace_ids
        if conversation_ids is not UNSET:
            field_dict["conversationIds"] = conversation_ids
        if limit_usd is not UNSET:
            field_dict["limitUsd"] = limit_usd
        if limit is not UNSET:
            field_dict["limit"] = limit
        if window is not UNSET:
            field_dict["window"] = window

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_backtest_body_evaluator import PostApiMonitorsBacktestBodyEvaluator
        from ..models.post_api_monitors_backtest_body_preconditions_item import (
            PostApiMonitorsBacktestBodyPreconditionsItem,
        )
        from ..models.post_api_monitors_backtest_body_schedule_type_0 import PostApiMonitorsBacktestBodyScheduleType0
        from ..models.post_api_monitors_backtest_body_window_type_0 import PostApiMonitorsBacktestBodyWindowType0
        from ..models.post_api_monitors_backtest_body_window_type_1 import PostApiMonitorsBacktestBodyWindowType1

        d = dict(src_dict)
        monitor_id = d.pop("monitorId", UNSET)

        query = d.pop("query", UNSET)

        _level = d.pop("level", UNSET)
        level: PostApiMonitorsBacktestBodyLevel | Unset
        if isinstance(_level, Unset):
            level = UNSET
        else:
            level = PostApiMonitorsBacktestBodyLevel(_level)

        def _parse_schedule(data: object) -> None | PostApiMonitorsBacktestBodyScheduleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                schedule_type_0 = PostApiMonitorsBacktestBodyScheduleType0.from_dict(data)

                return schedule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsBacktestBodyScheduleType0 | Unset, data)

        schedule = _parse_schedule(d.pop("schedule", UNSET))

        _preconditions = d.pop("preconditions", UNSET)
        preconditions: list[PostApiMonitorsBacktestBodyPreconditionsItem] | Unset = UNSET
        if _preconditions is not UNSET:
            preconditions = []
            for preconditions_item_data in _preconditions:
                preconditions_item = PostApiMonitorsBacktestBodyPreconditionsItem.from_dict(preconditions_item_data)

                preconditions.append(preconditions_item)

        evaluator_id = d.pop("evaluatorId", UNSET)

        evaluator_label = d.pop("evaluatorLabel", UNSET)

        evaluator_version = d.pop("evaluatorVersion", UNSET)

        _evaluator = d.pop("evaluator", UNSET)
        evaluator: PostApiMonitorsBacktestBodyEvaluator | Unset
        if isinstance(_evaluator, Unset):
            evaluator = UNSET
        else:
            evaluator = PostApiMonitorsBacktestBodyEvaluator.from_dict(_evaluator)

        trace_ids = cast(list[str], d.pop("traceIds", UNSET))

        conversation_ids = cast(list[str], d.pop("conversationIds", UNSET))

        limit_usd = d.pop("limitUsd", UNSET)

        limit = d.pop("limit", UNSET)

        def _parse_window(
            data: object,
        ) -> PostApiMonitorsBacktestBodyWindowType0 | PostApiMonitorsBacktestBodyWindowType1 | Unset:
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                window_type_0 = PostApiMonitorsBacktestBodyWindowType0.from_dict(data)

                return window_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            window_type_1 = PostApiMonitorsBacktestBodyWindowType1.from_dict(data)

            return window_type_1

        window = _parse_window(d.pop("window", UNSET))

        post_api_monitors_backtest_body = cls(
            monitor_id=monitor_id,
            query=query,
            level=level,
            schedule=schedule,
            preconditions=preconditions,
            evaluator_id=evaluator_id,
            evaluator_label=evaluator_label,
            evaluator_version=evaluator_version,
            evaluator=evaluator,
            trace_ids=trace_ids,
            conversation_ids=conversation_ids,
            limit_usd=limit_usd,
            limit=limit,
            window=window,
        )

        return post_api_monitors_backtest_body
