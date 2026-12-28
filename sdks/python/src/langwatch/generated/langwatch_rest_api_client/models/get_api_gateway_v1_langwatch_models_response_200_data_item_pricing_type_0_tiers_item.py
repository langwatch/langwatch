from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem")


@_attrs_define
class GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0TiersItem:
    """
    Attributes:
        input_per_1m_tokens_usd (float):
        below_input_tokens (float | Unset):
        pricing_version (str | Unset):
        charged_from (str | Unset):
    """

    input_per_1m_tokens_usd: float
    below_input_tokens: float | Unset = UNSET
    pricing_version: str | Unset = UNSET
    charged_from: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        input_per_1m_tokens_usd = self.input_per_1m_tokens_usd

        below_input_tokens = self.below_input_tokens

        pricing_version = self.pricing_version

        charged_from = self.charged_from

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "input_per_1m_tokens_usd": input_per_1m_tokens_usd,
            }
        )
        if below_input_tokens is not UNSET:
            field_dict["below_input_tokens"] = below_input_tokens
        if pricing_version is not UNSET:
            field_dict["pricing_version"] = pricing_version
        if charged_from is not UNSET:
            field_dict["charged_from"] = charged_from

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        input_per_1m_tokens_usd = d.pop("input_per_1m_tokens_usd")

        below_input_tokens = d.pop("below_input_tokens", UNSET)

        pricing_version = d.pop("pricing_version", UNSET)

        charged_from = d.pop("charged_from", UNSET)

        get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0_tiers_item = cls(
            input_per_1m_tokens_usd=input_per_1m_tokens_usd,
            below_input_tokens=below_input_tokens,
            pricing_version=pricing_version,
            charged_from=charged_from,
        )

        return get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0_tiers_item
