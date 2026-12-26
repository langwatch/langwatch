from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.post_api_monitors_describe_query_response_200_type_1_issues_item import (
        PostApiMonitorsDescribeQueryResponse200Type1IssuesItem,
    )


T = TypeVar("T", bound="PostApiMonitorsDescribeQueryResponse200Type1")


@_attrs_define
class PostApiMonitorsDescribeQueryResponse200Type1:
    """
    Attributes:
        valid (bool):
        issues (list[PostApiMonitorsDescribeQueryResponse200Type1IssuesItem]):
    """

    valid: bool
    issues: list[PostApiMonitorsDescribeQueryResponse200Type1IssuesItem]

    def to_dict(self) -> dict[str, Any]:
        valid = self.valid

        issues = []
        for issues_item_data in self.issues:
            issues_item = issues_item_data.to_dict()
            issues.append(issues_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "valid": valid,
                "issues": issues,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_describe_query_response_200_type_1_issues_item import (
            PostApiMonitorsDescribeQueryResponse200Type1IssuesItem,
        )

        d = dict(src_dict)
        valid = d.pop("valid")

        issues = []
        _issues = d.pop("issues")
        for issues_item_data in _issues:
            issues_item = PostApiMonitorsDescribeQueryResponse200Type1IssuesItem.from_dict(issues_item_data)

            issues.append(issues_item)

        post_api_monitors_describe_query_response_200_type_1 = cls(
            valid=valid,
            issues=issues,
        )

        return post_api_monitors_describe_query_response_200_type_1
