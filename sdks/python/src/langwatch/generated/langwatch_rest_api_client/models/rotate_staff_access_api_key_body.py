from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.rotate_staff_access_api_key_body_action import RotateStaffAccessApiKeyBodyAction

T = TypeVar("T", bound="RotateStaffAccessApiKeyBody")


@_attrs_define
class RotateStaffAccessApiKeyBody:
    """
    Attributes:
        api_key_id (str):
        action (RotateStaffAccessApiKeyBodyAction):
    """

    api_key_id: str
    action: RotateStaffAccessApiKeyBodyAction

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

        action = RotateStaffAccessApiKeyBodyAction(d.pop("action"))

        rotate_staff_access_api_key_body = cls(
            api_key_id=api_key_id,
            action=action,
        )

        return rotate_staff_access_api_key_body
