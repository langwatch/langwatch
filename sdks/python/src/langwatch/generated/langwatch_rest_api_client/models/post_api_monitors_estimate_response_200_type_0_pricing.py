from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_response_200_type_0_pricing_basis import (
    PostApiMonitorsEstimateResponse200Type0PricingBasis,
)
from ..models.post_api_monitors_estimate_response_200_type_0_pricing_sized_from_type_0 import (
    PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0,
)

T = TypeVar("T", bound="PostApiMonitorsEstimateResponse200Type0Pricing")


@_attrs_define
class PostApiMonitorsEstimateResponse200Type0Pricing:
    """
    Attributes:
        basis (PostApiMonitorsEstimateResponse200Type0PricingBasis):
        tokens_per_call (int | None):
        sized_from (None | PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0):
    """

    basis: PostApiMonitorsEstimateResponse200Type0PricingBasis
    tokens_per_call: int | None
    sized_from: None | PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0

    def to_dict(self) -> dict[str, Any]:
        basis = self.basis.value

        tokens_per_call: int | None
        tokens_per_call = self.tokens_per_call

        sized_from: None | str
        if isinstance(self.sized_from, PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0):
            sized_from = self.sized_from.value
        else:
            sized_from = self.sized_from

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "basis": basis,
                "tokensPerCall": tokens_per_call,
                "sizedFrom": sized_from,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        basis = PostApiMonitorsEstimateResponse200Type0PricingBasis(d.pop("basis"))

        def _parse_tokens_per_call(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        tokens_per_call = _parse_tokens_per_call(d.pop("tokensPerCall"))

        def _parse_sized_from(data: object) -> None | PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                sized_from_type_0 = PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0(data)

                return sized_from_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0, data)

        sized_from = _parse_sized_from(d.pop("sizedFrom"))

        post_api_monitors_estimate_response_200_type_0_pricing = cls(
            basis=basis,
            tokens_per_call=tokens_per_call,
            sized_from=sized_from,
        )

        return post_api_monitors_estimate_response_200_type_0_pricing
