from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item import (
        GetApiGatewayV1LangwatchModelsResponse200DataItem,
    )


T = TypeVar("T", bound="GetApiGatewayV1LangwatchModelsResponse200")


@_attrs_define
class GetApiGatewayV1LangwatchModelsResponse200:
    """
    Attributes:
        object_ (Literal['list']):
        data (list[GetApiGatewayV1LangwatchModelsResponse200DataItem]):
    """

    object_: Literal["list"]
    data: list[GetApiGatewayV1LangwatchModelsResponse200DataItem]

    def to_dict(self) -> dict[str, Any]:
        object_ = self.object_

        data = []
        for data_item_data in self.data:
            data_item = data_item_data.to_dict()
            data.append(data_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "object": object_,
                "data": data,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_gateway_v1_langwatch_models_response_200_data_item import (
            GetApiGatewayV1LangwatchModelsResponse200DataItem,
        )

        d = dict(src_dict)
        object_ = cast(Literal["list"], d.pop("object"))
        if object_ != "list":
            raise ValueError(f"object must match const 'list', got '{object_}'")

        data = []
        _data = d.pop("data")
        for data_item_data in _data:
            data_item = GetApiGatewayV1LangwatchModelsResponse200DataItem.from_dict(data_item_data)

            data.append(data_item)

        get_api_gateway_v1_langwatch_models_response_200 = cls(
            object_=object_,
            data=data,
        )

        return get_api_gateway_v1_langwatch_models_response_200
