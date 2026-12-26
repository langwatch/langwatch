from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiInsightsByIdResponse200SourceType0")


@_attrs_define
class GetApiInsightsByIdResponse200SourceType0:
    """
    Attributes:
        conversation_id (str):
        message_id (str):
    """

    conversation_id: str
    message_id: str

    def to_dict(self) -> dict[str, Any]:
        conversation_id = self.conversation_id

        message_id = self.message_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "conversationId": conversation_id,
                "messageId": message_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        conversation_id = d.pop("conversationId")

        message_id = d.pop("messageId")

        get_api_insights_by_id_response_200_source_type_0 = cls(
            conversation_id=conversation_id,
            message_id=message_id,
        )

        return get_api_insights_by_id_response_200_source_type_0
