from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.remove_staff_access_plus_address_domains_response_200_change import (
    RemoveStaffAccessPlusAddressDomainsResponse200Change,
)

T = TypeVar("T", bound="RemoveStaffAccessPlusAddressDomainsResponse200")


@_attrs_define
class RemoveStaffAccessPlusAddressDomainsResponse200:
    """
    Attributes:
        change (RemoveStaffAccessPlusAddressDomainsResponse200Change):
        changed (list[str]):
        unchanged (list[str]):
    """

    change: RemoveStaffAccessPlusAddressDomainsResponse200Change
    changed: list[str]
    unchanged: list[str]

    def to_dict(self) -> dict[str, Any]:
        change = self.change.value

        changed = self.changed

        unchanged = self.unchanged

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "change": change,
                "changed": changed,
                "unchanged": unchanged,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        change = RemoveStaffAccessPlusAddressDomainsResponse200Change(d.pop("change"))

        changed = cast(list[str], d.pop("changed"))

        unchanged = cast(list[str], d.pop("unchanged"))

        remove_staff_access_plus_address_domains_response_200 = cls(
            change=change,
            changed=changed,
            unchanged=unchanged,
        )

        return remove_staff_access_plus_address_domains_response_200
