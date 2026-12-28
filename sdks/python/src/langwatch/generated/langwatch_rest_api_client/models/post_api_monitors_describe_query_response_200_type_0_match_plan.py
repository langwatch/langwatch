from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_mode import (
    PostApiMonitorsDescribeQueryResponse200Type0MatchPlanMode,
)
from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_reads_item import (
    PostApiMonitorsDescribeQueryResponse200Type0MatchPlanReadsItem,
)
from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_version import (
    PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVersion,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_conditions_item import (
        PostApiMonitorsDescribeQueryResponse200Type0MatchPlanConditionsItem,
    )
    from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0 import (
        PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0,
    )
    from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_variables_item import (
        PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVariablesItem,
    )


T = TypeVar("T", bound="PostApiMonitorsDescribeQueryResponse200Type0MatchPlan")


@_attrs_define
class PostApiMonitorsDescribeQueryResponse200Type0MatchPlan:
    """
    Attributes:
        version (PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVersion):
        mode (PostApiMonitorsDescribeQueryResponse200Type0MatchPlanMode):
        conditions (list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanConditionsItem]):
        end (None | PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0):
        reads (list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanReadsItem]):
        depends_on (list[str]):
        variables (list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVariablesItem]):
        runs_after (list[str] | Unset):
    """

    version: PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVersion
    mode: PostApiMonitorsDescribeQueryResponse200Type0MatchPlanMode
    conditions: list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanConditionsItem]
    end: None | PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0
    reads: list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanReadsItem]
    depends_on: list[str]
    variables: list[PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVariablesItem]
    runs_after: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0 import (
            PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0,
        )

        version = self.version.value

        mode = self.mode.value

        conditions = []
        for conditions_item_data in self.conditions:
            conditions_item = conditions_item_data.to_dict()
            conditions.append(conditions_item)

        end: dict[str, Any] | None
        if isinstance(self.end, PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0):
            end = self.end.to_dict()
        else:
            end = self.end

        reads = []
        for reads_item_data in self.reads:
            reads_item = reads_item_data.value
            reads.append(reads_item)

        depends_on = self.depends_on

        variables = []
        for variables_item_data in self.variables:
            variables_item = variables_item_data.to_dict()
            variables.append(variables_item)

        runs_after: list[str] | Unset = UNSET
        if not isinstance(self.runs_after, Unset):
            runs_after = self.runs_after

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "version": version,
                "mode": mode,
                "conditions": conditions,
                "end": end,
                "reads": reads,
                "dependsOn": depends_on,
                "variables": variables,
            }
        )
        if runs_after is not UNSET:
            field_dict["runsAfter"] = runs_after

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_conditions_item import (
            PostApiMonitorsDescribeQueryResponse200Type0MatchPlanConditionsItem,
        )
        from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_end_type_0 import (
            PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0,
        )
        from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan_variables_item import (
            PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVariablesItem,
        )

        d = dict(src_dict)
        version = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVersion(d.pop("version"))

        mode = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanMode(d.pop("mode"))

        conditions = []
        _conditions = d.pop("conditions")
        for conditions_item_data in _conditions:
            conditions_item = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanConditionsItem.from_dict(
                conditions_item_data
            )

            conditions.append(conditions_item)

        def _parse_end(data: object) -> None | PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                end_type_0 = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0.from_dict(data)

                return end_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsDescribeQueryResponse200Type0MatchPlanEndType0, data)

        end = _parse_end(d.pop("end"))

        reads = []
        _reads = d.pop("reads")
        for reads_item_data in _reads:
            reads_item = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanReadsItem(reads_item_data)

            reads.append(reads_item)

        depends_on = cast(list[str], d.pop("dependsOn"))

        variables = []
        _variables = d.pop("variables")
        for variables_item_data in _variables:
            variables_item = PostApiMonitorsDescribeQueryResponse200Type0MatchPlanVariablesItem.from_dict(
                variables_item_data
            )

            variables.append(variables_item)

        runs_after = cast(list[str], d.pop("runsAfter", UNSET))

        post_api_monitors_describe_query_response_200_type_0_match_plan = cls(
            version=version,
            mode=mode,
            conditions=conditions,
            end=end,
            reads=reads,
            depends_on=depends_on,
            variables=variables,
            runs_after=runs_after,
        )

        return post_api_monitors_describe_query_response_200_type_0_match_plan
