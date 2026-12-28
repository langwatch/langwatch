from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiModelProvidersOrganizationByProviderBodyExtraHeadersItem")


@_attrs_define
class PostApiModelProvidersOrganizationByProviderBodyExtraHeadersItem:
    """
    Attributes:
        key (str):
        value (str | Unset):
        stored_key (str | Unset):
    """

    key: str
    value: str | Unset = UNSET
    stored_key: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        key = self.key

        value = self.value

        stored_key = self.stored_key

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "key": key,
            }
        )
        if value is not UNSET:
            field_dict["value"] = value
        if stored_key is not UNSET:
            field_dict["storedKey"] = stored_key

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        key = d.pop("key")

        value = d.pop("value", UNSET)

        stored_key = d.pop("storedKey", UNSET)

        post_api_model_providers_organization_by_provider_body_extra_headers_item = cls(
            key=key,
            value=value,
            stored_key=stored_key,
        )

        post_api_model_providers_organization_by_provider_body_extra_headers_item.additional_properties = d
        return post_api_model_providers_organization_by_provider_body_extra_headers_item

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
