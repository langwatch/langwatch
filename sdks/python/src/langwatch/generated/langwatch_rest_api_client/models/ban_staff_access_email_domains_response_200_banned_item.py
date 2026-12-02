from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.ban_staff_access_email_domains_response_200_banned_item_via import (
    BanStaffAccessEmailDomainsResponse200BannedItemVia,
)

if TYPE_CHECKING:
    from ..models.ban_staff_access_email_domains_response_200_banned_item_banned_by import (
        BanStaffAccessEmailDomainsResponse200BannedItemBannedBy,
    )


T = TypeVar("T", bound="BanStaffAccessEmailDomainsResponse200BannedItem")


@_attrs_define
class BanStaffAccessEmailDomainsResponse200BannedItem:
    """
    Attributes:
        domain (str):
        reason (None | str):
        banned_by (BanStaffAccessEmailDomainsResponse200BannedItemBannedBy):
        via (BanStaffAccessEmailDomainsResponse200BannedItemVia):
        staff_access_request_id (None | str):
        created_at (float):
    """

    domain: str
    reason: None | str
    banned_by: BanStaffAccessEmailDomainsResponse200BannedItemBannedBy
    via: BanStaffAccessEmailDomainsResponse200BannedItemVia
    staff_access_request_id: None | str
    created_at: float

    def to_dict(self) -> dict[str, Any]:
        domain = self.domain

        reason: None | str
        reason = self.reason

        banned_by = self.banned_by.to_dict()

        via = self.via.value

        staff_access_request_id: None | str
        staff_access_request_id = self.staff_access_request_id

        created_at = self.created_at

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "domain": domain,
                "reason": reason,
                "bannedBy": banned_by,
                "via": via,
                "staffAccessRequestId": staff_access_request_id,
                "createdAt": created_at,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.ban_staff_access_email_domains_response_200_banned_item_banned_by import (
            BanStaffAccessEmailDomainsResponse200BannedItemBannedBy,
        )

        d = dict(src_dict)
        domain = d.pop("domain")

        def _parse_reason(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        reason = _parse_reason(d.pop("reason"))

        banned_by = BanStaffAccessEmailDomainsResponse200BannedItemBannedBy.from_dict(d.pop("bannedBy"))

        via = BanStaffAccessEmailDomainsResponse200BannedItemVia(d.pop("via"))

        def _parse_staff_access_request_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        staff_access_request_id = _parse_staff_access_request_id(d.pop("staffAccessRequestId"))

        created_at = d.pop("createdAt")

        ban_staff_access_email_domains_response_200_banned_item = cls(
            domain=domain,
            reason=reason,
            banned_by=banned_by,
            via=via,
            staff_access_request_id=staff_access_request_id,
            created_at=created_at,
        )

        return ban_staff_access_email_domains_response_200_banned_item
