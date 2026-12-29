from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1")


@_attrs_define
class GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1:
    """
    Attributes:
        is_average (bool):
        per_1m_characters_usd (float):
    """

    is_average: bool
    per_1m_characters_usd: float

    def to_dict(self) -> dict[str, Any]:
        is_average = self.is_average

        per_1m_characters_usd = self.per_1m_characters_usd

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "is_average": is_average,
                "per_1m_characters_usd": per_1m_characters_usd,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        is_average = d.pop("is_average")

        per_1m_characters_usd = d.pop("per_1m_characters_usd")

        get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_1 = cls(
            is_average=is_average,
            per_1m_characters_usd=per_1m_characters_usd,
        )

        return get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_1
