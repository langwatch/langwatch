from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_describe_query_response_200_type_0_deterministic_issues_item import (
        PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItem,
    )
    from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan import (
        PostApiMonitorsDescribeQueryResponse200Type0MatchPlan,
    )


T = TypeVar("T", bound="PostApiMonitorsDescribeQueryResponse200Type0")


@_attrs_define
class PostApiMonitorsDescribeQueryResponse200Type0:
    """
    Attributes:
        valid (bool):
        match_plan (PostApiMonitorsDescribeQueryResponse200Type0MatchPlan):
        deterministic_issues (list[PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItem] | Unset):
    """

    valid: bool
    match_plan: PostApiMonitorsDescribeQueryResponse200Type0MatchPlan
    deterministic_issues: list[PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        valid = self.valid

        match_plan = self.match_plan.to_dict()

        deterministic_issues: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.deterministic_issues, Unset):
            deterministic_issues = []
            for deterministic_issues_item_data in self.deterministic_issues:
                deterministic_issues_item = deterministic_issues_item_data.to_dict()
                deterministic_issues.append(deterministic_issues_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "valid": valid,
                "matchPlan": match_plan,
            }
        )
        if deterministic_issues is not UNSET:
            field_dict["deterministicIssues"] = deterministic_issues

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_describe_query_response_200_type_0_deterministic_issues_item import (
            PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItem,
        )
        from ..models.post_api_monitors_describe_query_response_200_type_0_match_plan import (
            PostApiMonitorsDescribeQueryResponse200Type0MatchPlan,
        )

        d = dict(src_dict)
        valid = d.pop("valid")

        match_plan = PostApiMonitorsDescribeQueryResponse200Type0MatchPlan.from_dict(d.pop("matchPlan"))

        _deterministic_issues = d.pop("deterministicIssues", UNSET)
        deterministic_issues: list[PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItem] | Unset = UNSET
        if _deterministic_issues is not UNSET:
            deterministic_issues = []
            for deterministic_issues_item_data in _deterministic_issues:
                deterministic_issues_item = (
                    PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItem.from_dict(
                        deterministic_issues_item_data
                    )
                )

                deterministic_issues.append(deterministic_issues_item)

        post_api_monitors_describe_query_response_200_type_0 = cls(
            valid=valid,
            match_plan=match_plan,
            deterministic_issues=deterministic_issues,
        )

        return post_api_monitors_describe_query_response_200_type_0
