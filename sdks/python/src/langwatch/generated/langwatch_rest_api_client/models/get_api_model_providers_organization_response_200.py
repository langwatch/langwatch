from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_model_providers_organization_response_200_providers_item import (
        GetApiModelProvidersOrganizationResponse200ProvidersItem,
    )


T = TypeVar("T", bound="GetApiModelProvidersOrganizationResponse200")


@_attrs_define
class GetApiModelProvidersOrganizationResponse200:
    """
    Attributes:
        providers (list[GetApiModelProvidersOrganizationResponse200ProvidersItem]):
    """

    providers: list[GetApiModelProvidersOrganizationResponse200ProvidersItem]

    def to_dict(self) -> dict[str, Any]:
        providers = []
        for providers_item_data in self.providers:
            providers_item = providers_item_data.to_dict()
            providers.append(providers_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "providers": providers,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_model_providers_organization_response_200_providers_item import (
            GetApiModelProvidersOrganizationResponse200ProvidersItem,
        )

        d = dict(src_dict)
        providers = []
        _providers = d.pop("providers")
        for providers_item_data in _providers:
            providers_item = GetApiModelProvidersOrganizationResponse200ProvidersItem.from_dict(providers_item_data)

            providers.append(providers_item)

        get_api_model_providers_organization_response_200 = cls(
            providers=providers,
        )

        return get_api_model_providers_organization_response_200
