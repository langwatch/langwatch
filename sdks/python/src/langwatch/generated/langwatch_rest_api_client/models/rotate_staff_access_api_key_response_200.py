from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.rotate_staff_access_api_key_response_200_action import RotateStaffAccessApiKeyResponse200Action

T = TypeVar("T", bound="RotateStaffAccessApiKeyResponse200")


@_attrs_define
class RotateStaffAccessApiKeyResponse200:
    """
    Attributes:
        api_key_id (str):
        api_key_name (str):
        action (RotateStaffAccessApiKeyResponse200Action):
        token (None | str):
    """

    api_key_id: str
    api_key_name: str
    action: RotateStaffAccessApiKeyResponse200Action
    token: None | str

    def to_dict(self) -> dict[str, Any]:
        api_key_id = self.api_key_id

        api_key_name = self.api_key_name

        action = self.action.value

        token: None | str
        token = self.token

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "apiKeyId": api_key_id,
                "apiKeyName": api_key_name,
                "action": action,
                "token": token,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        api_key_id = d.pop("apiKeyId")

        api_key_name = d.pop("apiKeyName")

        action = RotateStaffAccessApiKeyResponse200Action(d.pop("action"))

        def _parse_token(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        token = _parse_token(d.pop("token"))

        rotate_staff_access_api_key_response_200 = cls(
            api_key_id=api_key_id,
            api_key_name=api_key_name,
            action=action,
            token=token,
        )

        return rotate_staff_access_api_key_response_200
