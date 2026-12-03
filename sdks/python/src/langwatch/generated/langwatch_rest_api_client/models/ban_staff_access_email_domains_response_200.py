from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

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
        already_banned (list[str]):
    """

    banned: list[BanStaffAccessEmailDomainsResponse200BannedItem]
    already_banned: list[str]

    def to_dict(self) -> dict[str, Any]:
        banned = []
        for banned_item_data in self.banned:
            banned_item = banned_item_data.to_dict()
            banned.append(banned_item)

        already_banned = self.already_banned

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "banned": banned,
                "alreadyBanned": already_banned,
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

        already_banned = cast(list[str], d.pop("alreadyBanned"))

        ban_staff_access_email_domains_response_200 = cls(
            banned=banned,
            already_banned=already_banned,
        )

        return ban_staff_access_email_domains_response_200
