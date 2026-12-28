from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItemAt")


@_attrs_define
class PostApiMonitorsDescribeQueryResponse200Type0DeterministicIssuesItemAt:
    """
    Attributes:
        line (float):
        column (float):
    """

    line: float
    column: float

    def to_dict(self) -> dict[str, Any]:
        line = self.line

        column = self.column

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "line": line,
                "column": column,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        line = d.pop("line")

        column = d.pop("column")

        post_api_monitors_describe_query_response_200_type_0_deterministic_issues_item_at = cls(
            line=line,
            column=column,
        )

        return post_api_monitors_describe_query_response_200_type_0_deterministic_issues_item_at
