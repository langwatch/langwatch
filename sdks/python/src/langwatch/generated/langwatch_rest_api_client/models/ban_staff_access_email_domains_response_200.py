from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.ban_staff_access_email_domains_response_200_banned_item import (
        BanStaffAccessEmailDomainsResponse200BannedItem,
    )


T = TypeVar("T", bound="BanStaffAccessEmailDomainsResponse200")


@_attrs_define
class BanStaffAccessEmailDomainsResponse200:
    """
    Attributes:
        banned (list[BanStaffAccessEmailDomainsResponse200BannedItem]):
    """

    banned: list[BanStaffAccessEmailDomainsResponse200BannedItem]

    def to_dict(self) -> dict[str, Any]:
        banned = []
        for banned_item_data in self.banned:
            banned_item = banned_item_data.to_dict()
            banned.append(banned_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "banned": banned,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.ban_staff_access_email_domains_response_200_banned_item import (
            BanStaffAccessEmailDomainsResponse200BannedItem,
        )

        d = dict(src_dict)
        banned = []
        _banned = d.pop("banned")
        for banned_item_data in _banned:
            banned_item = BanStaffAccessEmailDomainsResponse200BannedItem.from_dict(banned_item_data)

            banned.append(banned_item)

        ban_staff_access_email_domains_response_200 = cls(
            banned=banned,
        )

        return ban_staff_access_email_domains_response_200
