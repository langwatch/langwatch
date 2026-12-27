from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0_conditions_item import (
        PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0ConditionsItem,
    )


T = TypeVar("T", bound="PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0")


@_attrs_define
class PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0:
    """
    Attributes:
        on_ended_attribute (bool):
        quiet_minutes (int | None):
        conditions (list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0ConditionsItem]):
    """

    on_ended_attribute: bool
    quiet_minutes: int | None
    conditions: list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0ConditionsItem]

    def to_dict(self) -> dict[str, Any]:
        on_ended_attribute = self.on_ended_attribute

        quiet_minutes: int | None
        quiet_minutes = self.quiet_minutes

        conditions = []
        for conditions_item_data in self.conditions:
            conditions_item = conditions_item_data.to_dict()
            conditions.append(conditions_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "onEndedAttribute": on_ended_attribute,
                "quietMinutes": quiet_minutes,
                "conditions": conditions,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0_conditions_item import (
            PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0ConditionsItem,
        )

        d = dict(src_dict)
        on_ended_attribute = d.pop("onEndedAttribute")

        def _parse_quiet_minutes(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        quiet_minutes = _parse_quiet_minutes(d.pop("quietMinutes"))

        conditions = []
        _conditions = d.pop("conditions")
        for conditions_item_data in _conditions:
            conditions_item = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0ConditionsItem.from_dict(
                conditions_item_data
            )

            conditions.append(conditions_item)

        post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0 = cls(
            on_ended_attribute=on_ended_attribute,
            quiet_minutes=quiet_minutes,
            conditions=conditions,
        )

        return post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0
