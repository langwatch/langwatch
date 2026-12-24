from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_estimate_response_200_type_1_issues_item_at import (
        PostApiMonitorsEstimateResponse200Type1IssuesItemAt,
    )


T = TypeVar("T", bound="PostApiMonitorsEstimateResponse200Type1IssuesItem")


@_attrs_define
class PostApiMonitorsEstimateResponse200Type1IssuesItem:
    """
    Attributes:
        field (str):
        code (str):
        message (str):
        at (PostApiMonitorsEstimateResponse200Type1IssuesItemAt | Unset):
    """

    field: str
    code: str
    message: str
    at: PostApiMonitorsEstimateResponse200Type1IssuesItemAt | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        field = self.field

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
        from ..models.post_api_monitors_estimate_response_200_type_1_issues_item_at import (
            PostApiMonitorsEstimateResponse200Type1IssuesItemAt,
        )

        d = dict(src_dict)
        field = d.pop("field")

        code = d.pop("code")

        message = d.pop("message")

        _at = d.pop("at", UNSET)
        at: PostApiMonitorsEstimateResponse200Type1IssuesItemAt | Unset
        if isinstance(_at, Unset):
            at = UNSET
        else:
            at = PostApiMonitorsEstimateResponse200Type1IssuesItemAt.from_dict(_at)

        post_api_monitors_estimate_response_200_type_1_issues_item = cls(
            field=field,
            code=code,
            message=message,
            at=at,
        )

        return post_api_monitors_estimate_response_200_type_1_issues_item
