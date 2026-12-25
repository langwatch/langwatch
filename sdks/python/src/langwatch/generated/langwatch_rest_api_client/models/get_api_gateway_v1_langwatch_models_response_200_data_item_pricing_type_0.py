from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0_tiers_item import (
        GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem,
    )


T = TypeVar("T", bound="GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0")


@_attrs_define
class GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0:
    """
    Attributes:
        is_average (bool):
        input_per_1m_tokens_usd (float):
        output_per_1m_tokens_usd (float):
        pricing_version (str | Unset):
        tiers (list[GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem] | Unset):
    """

    is_average: bool
    input_per_1m_tokens_usd: float
    output_per_1m_tokens_usd: float
    pricing_version: str | Unset = UNSET
    tiers: list[GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        is_average = self.is_average

        input_per_1m_tokens_usd = self.input_per_1m_tokens_usd

        output_per_1m_tokens_usd = self.output_per_1m_tokens_usd

        pricing_version = self.pricing_version

        tiers: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.tiers, Unset):
            tiers = []
            for tiers_item_data in self.tiers:
                tiers_item = tiers_item_data.to_dict()
                tiers.append(tiers_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "is_average": is_average,
                "input_per_1m_tokens_usd": input_per_1m_tokens_usd,
                "output_per_1m_tokens_usd": output_per_1m_tokens_usd,
            }
        )
        if pricing_version is not UNSET:
            field_dict["pricing_version"] = pricing_version
        if tiers is not UNSET:
            field_dict["tiers"] = tiers

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0_tiers_item import (
            GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem,
        )

        d = dict(src_dict)
        is_average = d.pop("is_average")

        input_per_1m_tokens_usd = d.pop("input_per_1m_tokens_usd")

        output_per_1m_tokens_usd = d.pop("output_per_1m_tokens_usd")

        pricing_version = d.pop("pricing_version", UNSET)

        _tiers = d.pop("tiers", UNSET)
        tiers: list[GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem] | Unset = UNSET
        if _tiers is not UNSET:
            tiers = []
            for tiers_item_data in _tiers:
                tiers_item = GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem.from_dict(
                    tiers_item_data
                )

                tiers.append(tiers_item)

        get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0 = cls(
            is_average=is_average,
            input_per_1m_tokens_usd=input_per_1m_tokens_usd,
            output_per_1m_tokens_usd=output_per_1m_tokens_usd,
            pricing_version=pricing_version,
            tiers=tiers,
        )

        return get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0
