from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_describe_query_body_level import PostApiMonitorsDescribeQueryBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_describe_query_body_end_rule_type_0 import (
        PostApiMonitorsDescribeQueryBodyEndRuleType0,
    )
    from ..models.post_api_monitors_describe_query_body_schedule_type_0 import (
        PostApiMonitorsDescribeQueryBodyScheduleType0,
    )


T = TypeVar("T", bound="PostApiMonitorsDescribeQueryBody")


@_attrs_define
class PostApiMonitorsDescribeQueryBody:
    """
    Attributes:
        level (PostApiMonitorsDescribeQueryBodyLevel):
        query (str):
        end_rule (None | PostApiMonitorsDescribeQueryBodyEndRuleType0 | Unset):
        schedule (None | PostApiMonitorsDescribeQueryBodyScheduleType0 | Unset):
    """

    level: PostApiMonitorsDescribeQueryBodyLevel
    query: str
    end_rule: None | PostApiMonitorsDescribeQueryBodyEndRuleType0 | Unset = UNSET
    schedule: None | PostApiMonitorsDescribeQueryBodyScheduleType0 | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_monitors_describe_query_body_end_rule_type_0 import (
            PostApiMonitorsDescribeQueryBodyEndRuleType0,
        )
        from ..models.post_api_monitors_describe_query_body_schedule_type_0 import (
            PostApiMonitorsDescribeQueryBodyScheduleType0,
        )

        level = self.level.value

        query = self.query

        end_rule: dict[str, Any] | None | Unset
        if isinstance(self.end_rule, Unset):
            end_rule = UNSET
        elif isinstance(self.end_rule, PostApiMonitorsDescribeQueryBodyEndRuleType0):
            end_rule = self.end_rule.to_dict()
        else:
            end_rule = self.end_rule

        schedule: dict[str, Any] | None | Unset
        if isinstance(self.schedule, Unset):
            schedule = UNSET
        elif isinstance(self.schedule, PostApiMonitorsDescribeQueryBodyScheduleType0):
            schedule = self.schedule.to_dict()
        else:
            schedule = self.schedule

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "level": level,
                "query": query,
            }
        )
        if end_rule is not UNSET:
            field_dict["endRule"] = end_rule
        if schedule is not UNSET:
            field_dict["schedule"] = schedule

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_describe_query_body_end_rule_type_0 import (
            PostApiMonitorsDescribeQueryBodyEndRuleType0,
        )
        from ..models.post_api_monitors_describe_query_body_schedule_type_0 import (
            PostApiMonitorsDescribeQueryBodyScheduleType0,
        )

        d = dict(src_dict)
        level = PostApiMonitorsDescribeQueryBodyLevel(d.pop("level"))

        query = d.pop("query")

        def _parse_end_rule(data: object) -> None | PostApiMonitorsDescribeQueryBodyEndRuleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                end_rule_type_0 = PostApiMonitorsDescribeQueryBodyEndRuleType0.from_dict(data)

                return end_rule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsDescribeQueryBodyEndRuleType0 | Unset, data)

        end_rule = _parse_end_rule(d.pop("endRule", UNSET))

        def _parse_schedule(data: object) -> None | PostApiMonitorsDescribeQueryBodyScheduleType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                schedule_type_0 = PostApiMonitorsDescribeQueryBodyScheduleType0.from_dict(data)

                return schedule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsDescribeQueryBodyScheduleType0 | Unset, data)

        schedule = _parse_schedule(d.pop("schedule", UNSET))

        post_api_monitors_describe_query_body = cls(
            level=level,
            query=query,
            end_rule=end_rule,
            schedule=schedule,
        )

        return post_api_monitors_describe_query_body
