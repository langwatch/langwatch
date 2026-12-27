from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_preview_body_level import PostApiMonitorsPreviewBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_preview_body_evaluator import PostApiMonitorsPreviewBodyEvaluator
    from ..models.post_api_monitors_preview_body_preconditions_item import PostApiMonitorsPreviewBodyPreconditionsItem
    from ..models.post_api_monitors_preview_body_schedule_type_0 import PostApiMonitorsPreviewBodyScheduleType0
    from ..models.post_api_monitors_preview_body_window_type_0 import PostApiMonitorsPreviewBodyWindowType0
    from ..models.post_api_monitors_preview_body_window_type_1 import PostApiMonitorsPreviewBodyWindowType1


T = TypeVar("T", bound="PostApiMonitorsPreviewBody")


@_attrs_define
class PostApiMonitorsPreviewBody:
    """
    Attributes:
        monitor_id (str | Unset): A saved online evaluation, as GET /api/v1/monitors lists it. The other fields change
            what is tested; nothing is saved.
        query (str | Unset): The LangWatchQL query that picks the traces; its aliased selections are the evaluator's
            variables. Needed without monitorId.
        level (PostApiMonitorsPreviewBodyLevel | Unset): What one result is about: trace, conversation or batch.
            Default: trace.
        schedule (None | PostApiMonitorsPreviewBodyScheduleType0 | Unset): At batch level, the schedule whose latest
            closed window is read. Default: the last day.
        preconditions (list[PostApiMonitorsPreviewBodyPreconditionsItem] | Unset): Conditions a matched trace must also
            meet, as POST /api/v1/monitors takes them.
        evaluator_id (str | Unset): A saved evaluator, in place of the online evaluation's own.
        evaluator_label (str | Unset): The evaluator's deploy label to run. Default: its latest version.
        evaluator_version (int | Unset): The evaluator's version to run, in place of a label.
        evaluator (PostApiMonitorsPreviewBodyEvaluator | Unset): An evaluator that is not saved, in place of
            evaluatorId.
        limit (int | Unset): How many traces to list, newest first, 1 to 50. Default: 5.
        window (PostApiMonitorsPreviewBodyWindowType0 | PostApiMonitorsPreviewBodyWindowType1 | Unset): The last days,
            or from and to as ISO 8601 instants, 90 days at most. Default: the last 7 days, or a batch's latest window.
    """

    monitor_id: str | Unset = UNSET
    query: str | Unset = UNSET
    level: PostApiMonitorsPreviewBodyLevel | Unset = UNSET
    schedule: None | PostApiMonitorsPreviewBodyScheduleType0 | Unset = UNSET
    preconditions: list[PostApiMonitorsPreviewBodyPreconditionsItem] | Unset = UNSET
    evaluator_id: str | Unset = UNSET
    evaluator_label: str | Unset = UNSET
    evaluator_version: int | Unset = UNSET
    evaluator: PostApiMonitorsPreviewBodyEvaluator | Unset = UNSET
    limit: int | Unset = 5
    window: PostApiMonitorsPreviewBodyWindowType0 | PostApiMonitorsPreviewBodyWindowType1 | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_monitors_preview_body_schedule_type_0 import PostApiMonitorsPreviewBodyScheduleType0
        from ..models.post_api_monitors_preview_body_window_type_0 import PostApiMonitorsPreviewBodyWindowType0

        monitor_id = self.monitor_id

        query = self.query

        level: str | Unset = UNSET
        if not isinstance(self.level, Unset):
            level = self.level.value

        schedule: dict[str, Any] | None | Unset
        if isinstance(self.schedule, Unset):
            schedule = UNSET
        elif isinstance(self.schedule, PostApiMonitorsPreviewBodyScheduleType0):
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

        limit = self.limit

        window: dict[str, Any] | Unset
        if isinstance(self.window, Unset):
            window = UNSET
        elif isinstance(self.window, PostApiMonitorsPreviewBodyWindowType0):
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
        if limit is not UNSET:
            field_dict["limit"] = limit
        if window is not UNSET:
            field_dict["window"] = window

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_preview_body_evaluator import PostApiMonitorsPreviewBodyEvaluator
        from ..models.post_api_monitors_preview_body_preconditions_item import (
            PostApiMonitorsPreviewBodyPreconditionsItem,
        )
        from ..models.post_api_monitors_preview_body_schedule_type_0 import PostApiMonitorsPreviewBodyScheduleType0
        from ..models.post_api_monitors_preview_body_window_type_0 import PostApiMonitorsPreviewBodyWindowType0
        from ..models.post_api_monitors_preview_body_window_type_1 import PostApiMonitorsPreviewBodyWindowType1

        d = dict(src_dict)
        monitor_id = d.pop("monitorId", UNSET)

        query = d.pop("query", UNSET)

        _level = d.pop("level", UNSET)
        level: PostApiMonitorsPreviewBodyLevel | Unset
        if isinstance(_level, Unset):
            level = UNSET
        else:
            level = PostApiMonitorsPreviewBodyLevel(_level)

        def _parse_schedule(data: object) -> None | PostApiMonitorsPreviewBodyScheduleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                schedule_type_0 = PostApiMonitorsPreviewBodyScheduleType0.from_dict(data)

                return schedule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsPreviewBodyScheduleType0 | Unset, data)

        schedule = _parse_schedule(d.pop("schedule", UNSET))

        _preconditions = d.pop("preconditions", UNSET)
        preconditions: list[PostApiMonitorsPreviewBodyPreconditionsItem] | Unset = UNSET
        if _preconditions is not UNSET:
            preconditions = []
            for preconditions_item_data in _preconditions:
                preconditions_item = PostApiMonitorsPreviewBodyPreconditionsItem.from_dict(preconditions_item_data)

                preconditions.append(preconditions_item)

        evaluator_id = d.pop("evaluatorId", UNSET)

        evaluator_label = d.pop("evaluatorLabel", UNSET)

        evaluator_version = d.pop("evaluatorVersion", UNSET)

        _evaluator = d.pop("evaluator", UNSET)
        evaluator: PostApiMonitorsPreviewBodyEvaluator | Unset
        if isinstance(_evaluator, Unset):
            evaluator = UNSET
        else:
            evaluator = PostApiMonitorsPreviewBodyEvaluator.from_dict(_evaluator)

        limit = d.pop("limit", UNSET)

        def _parse_window(
            data: object,
        ) -> PostApiMonitorsPreviewBodyWindowType0 | PostApiMonitorsPreviewBodyWindowType1 | Unset:
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                window_type_0 = PostApiMonitorsPreviewBodyWindowType0.from_dict(data)

                return window_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            window_type_1 = PostApiMonitorsPreviewBodyWindowType1.from_dict(data)

            return window_type_1

        window = _parse_window(d.pop("window", UNSET))

        post_api_monitors_preview_body = cls(
            monitor_id=monitor_id,
            query=query,
            level=level,
            schedule=schedule,
            preconditions=preconditions,
            evaluator_id=evaluator_id,
            evaluator_label=evaluator_label,
            evaluator_version=evaluator_version,
            evaluator=evaluator,
            limit=limit,
            window=window,
        )

        return post_api_monitors_preview_body
