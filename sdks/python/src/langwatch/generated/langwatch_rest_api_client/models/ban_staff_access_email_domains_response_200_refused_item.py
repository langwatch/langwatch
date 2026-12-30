from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="BanStaffAccessEmailDomainsResponse200RefusedItem")


@_attrs_define
class BanStaffAccessEmailDomainsResponse200RefusedItem:
    """
    Attributes:
        domain (str):
        code (str):
        message (str):
    """

    domain: str
    code: str
    message: str

    def to_dict(self) -> dict[str, Any]:
        domain = self.domain

        code = self.code

        message = self.message

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "domain": domain,
                "code": code,
                "message": message,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        domain = d.pop("domain")

        code = d.pop("code")

        message = d.pop("message")

        ban_staff_access_email_domains_response_200_refused_item = cls(
            domain=domain,
            code=code,
            message=message,
        )

        return ban_staff_access_email_domains_response_200_refused_item
