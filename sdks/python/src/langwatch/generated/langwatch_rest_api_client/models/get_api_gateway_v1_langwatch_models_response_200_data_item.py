from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0 import (
        GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0,
    )
    from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_1 import (
        GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1,
    )


T = TypeVar("T", bound="GetApiGatewayV1LangwatchModelsResponse200DataItem")


@_attrs_define
class GetApiGatewayV1LangwatchModelsResponse200DataItem:
    """
    Attributes:
        id (str):
        object_ (Literal['model']):
        created (Literal[0]):
        owned_by (Literal['langwatch']):
        pricing (GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0 |
            GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1):
    """

    id: str
    object_: Literal["model"]
    created: Literal[0]
    owned_by: Literal["langwatch"]
    pricing: (
        GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0
        | GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1
    )

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0 import (
            GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0,
        )

        id = self.id

        object_ = self.object_

        created = self.created

        owned_by = self.owned_by

        pricing: dict[str, Any]
        if isinstance(self.pricing, GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0):
            pricing = self.pricing.to_dict()
        else:
            pricing = self.pricing.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "object": object_,
                "created": created,
                "owned_by": owned_by,
                "pricing": pricing,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_0 import (
            GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0,
        )
        from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item_pricing_type_1 import (
            GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1,
        )

        d = dict(src_dict)
        id = d.pop("id")

        object_ = cast(Literal["model"], d.pop("object"))
        if object_ != "model":
            raise ValueError(f"object must match const 'model', got '{object_}'")

        created = cast(Literal[0], d.pop("created"))
        if created != 0:
            raise ValueError(f"created must match const 0, got '{created}'")

        owned_by = cast(Literal["langwatch"], d.pop("owned_by"))
        if owned_by != "langwatch":
            raise ValueError(f"owned_by must match const 'langwatch', got '{owned_by}'")

        def _parse_pricing(
            data: object,
        ) -> (
            GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0
            | GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1
        ):
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                pricing_type_0 = GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType0.from_dict(data)

                return pricing_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            pricing_type_1 = GetApiGatewayV1LangwatchModelsResponse200DataItemPricingType1.from_dict(data)

            return pricing_type_1

        pricing = _parse_pricing(d.pop("pricing"))

        get_api_gateway_v1_langwatch_models_response_200_data_item = cls(
            id=id,
            object_=object_,
            created=created,
            owned_by=owned_by,
            pricing=pricing,
        )

        return get_api_gateway_v1_langwatch_models_response_200_data_item
