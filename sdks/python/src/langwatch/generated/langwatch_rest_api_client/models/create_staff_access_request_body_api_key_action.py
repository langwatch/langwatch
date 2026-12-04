from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.create_staff_access_request_body_api_key_action_action import (
    CreateStaffAccessRequestBodyApiKeyActionAction,
)

T = TypeVar("T", bound="CreateStaffAccessRequestBodyApiKeyAction")


@_attrs_define
class CreateStaffAccessRequestBodyApiKeyAction:
    """
    Attributes:
        api_key_id (str):
        action (CreateStaffAccessRequestBodyApiKeyActionAction):
    """

    api_key_id: str
    action: CreateStaffAccessRequestBodyApiKeyActionAction

    def to_dict(self) -> dict[str, Any]:
        api_key_id = self.api_key_id

        action = self.action.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "apiKeyId": api_key_id,
                "action": action,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        api_key_id = d.pop("apiKeyId")

        action = CreateStaffAccessRequestBodyApiKeyActionAction(d.pop("action"))

        create_staff_access_request_body_api_key_action = cls(
            api_key_id=api_key_id,
            action=action,
        )

        return create_staff_access_request_body_api_key_action
