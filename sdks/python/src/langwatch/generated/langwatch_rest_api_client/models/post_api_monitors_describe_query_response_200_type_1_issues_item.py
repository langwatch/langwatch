from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_monitors_describe_query_response_200_type_1_issues_item_field import (
    PostApiMonitorsDescribeQueryResponse200Type1IssuesItemField,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_describe_query_response_200_type_1_issues_item_at import (
        PostApiMonitorsDescribeQueryResponse200Type1IssuesItemAt,
    )


T = TypeVar("T", bound="PostApiMonitorsDescribeQueryResponse200Type1IssuesItem")


@_attrs_define
class PostApiMonitorsDescribeQueryResponse200Type1IssuesItem:
    """
    Attributes:
        field (PostApiMonitorsDescribeQueryResponse200Type1IssuesItemField):
        code (str):
        message (str):
        at (PostApiMonitorsDescribeQueryResponse200Type1IssuesItemAt | Unset):
    """

    field: PostApiMonitorsDescribeQueryResponse200Type1IssuesItemField
    code: str
    message: str
    at: PostApiMonitorsDescribeQueryResponse200Type1IssuesItemAt | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        field = self.field.value

        code = self.code

        message = self.message

        at: dict[str, Any] | Unset = UNSET
        if not isinstance(self.at, Unset):
            at = self.at.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "field": field,
                "code": code,
                "message": message,
            }
        )
        if at is not UNSET:
            field_dict["at"] = at

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_describe_query_response_200_type_1_issues_item_at import (
            PostApiMonitorsDescribeQueryResponse200Type1IssuesItemAt,
        )

        d = dict(src_dict)
        field = PostApiMonitorsDescribeQueryResponse200Type1IssuesItemField(d.pop("field"))

        code = d.pop("code")

        message = d.pop("message")

        _at = d.pop("at", UNSET)
        at: PostApiMonitorsDescribeQueryResponse200Type1IssuesItemAt | Unset
        if isinstance(_at, Unset):
            at = UNSET
        else:
            at = PostApiMonitorsDescribeQueryResponse200Type1IssuesItemAt.from_dict(_at)

        post_api_monitors_describe_query_response_200_type_1_issues_item = cls(
            field=field,
            code=code,
            message=message,
            at=at,
        )

        return post_api_monitors_describe_query_response_200_type_1_issues_item
