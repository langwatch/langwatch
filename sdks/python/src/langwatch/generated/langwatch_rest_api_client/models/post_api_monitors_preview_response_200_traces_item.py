from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_preview_response_200_traces_item_variables import (
        PostApiMonitorsPreviewResponse200TracesItemVariables,
    )


T = TypeVar("T", bound="PostApiMonitorsPreviewResponse200TracesItem")


@_attrs_define
class PostApiMonitorsPreviewResponse200TracesItem:
    """
    Attributes:
        trace_id (str):
        variables (PostApiMonitorsPreviewResponse200TracesItemVariables):
        conversation_id (str | Unset):
    """

    trace_id: str
    variables: PostApiMonitorsPreviewResponse200TracesItemVariables
    conversation_id: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        trace_id = self.trace_id

        variables = self.variables.to_dict()

        conversation_id = self.conversation_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "traceId": trace_id,
                "variables": variables,
            }
        )
        if conversation_id is not UNSET:
            field_dict["conversationId"] = conversation_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_preview_response_200_traces_item_variables import (
            PostApiMonitorsPreviewResponse200TracesItemVariables,
        )

        d = dict(src_dict)
        trace_id = d.pop("traceId")

        variables = PostApiMonitorsPreviewResponse200TracesItemVariables.from_dict(d.pop("variables"))

        conversation_id = d.pop("conversationId", UNSET)

        post_api_monitors_preview_response_200_traces_item = cls(
            trace_id=trace_id,
            variables=variables,
            conversation_id=conversation_id,
        )

        return post_api_monitors_preview_response_200_traces_item
