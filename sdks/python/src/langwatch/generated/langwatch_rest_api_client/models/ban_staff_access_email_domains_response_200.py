from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.ban_staff_access_email_domains_response_200_banned_item import (
        BanStaffAccessEmailDomainsResponse200BannedItem,
    )
    from ..models.ban_staff_access_email_domains_response_200_refused_item import (
        BanStaffAccessEmailDomainsResponse200RefusedItem,
    )


T = TypeVar("T", bound="BanStaffAccessEmailDomainsResponse200")


@_attrs_define
class BanStaffAccessEmailDomainsResponse200:
    """
    Attributes:
        banned (list[BanStaffAccessEmailDomainsResponse200BannedItem]):
        already_banned (list[str]):
        refused (list[BanStaffAccessEmailDomainsResponse200RefusedItem]):
    """

    banned: list[BanStaffAccessEmailDomainsResponse200BannedItem]
    already_banned: list[str]
    refused: list[BanStaffAccessEmailDomainsResponse200RefusedItem]

    def to_dict(self) -> dict[str, Any]:
        banned = []
        for banned_item_data in self.banned:
            banned_item = banned_item_data.to_dict()
            banned.append(banned_item)

        already_banned = self.already_banned

        refused = []
        for refused_item_data in self.refused:
            refused_item = refused_item_data.to_dict()
            refused.append(refused_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "banned": banned,
                "alreadyBanned": already_banned,
                "refused": refused,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.ban_staff_access_email_domains_response_200_banned_item import (
            BanStaffAccessEmailDomainsResponse200BannedItem,
        )
        from ..models.ban_staff_access_email_domains_response_200_refused_item import (
            BanStaffAccessEmailDomainsResponse200RefusedItem,
        )

        d = dict(src_dict)
        banned = []
        _banned = d.pop("banned")
        for banned_item_data in _banned:
            banned_item = BanStaffAccessEmailDomainsResponse200BannedItem.from_dict(banned_item_data)

            banned.append(banned_item)

        already_banned = cast(list[str], d.pop("alreadyBanned"))

        refused = []
        _refused = d.pop("refused")
        for refused_item_data in _refused:
            refused_item = BanStaffAccessEmailDomainsResponse200RefusedItem.from_dict(refused_item_data)

            refused.append(refused_item)

        ban_staff_access_email_domains_response_200 = cls(
            banned=banned,
            already_banned=already_banned,
            refused=refused,
        )

        return ban_staff_access_email_domains_response_200
