from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_credits_response_200_auto_top_up_status import GetApiCreditsResponse200AutoTopUpStatus

T = TypeVar("T", bound="GetApiCreditsResponse200AutoTopUp")


@_attrs_define
class GetApiCreditsResponse200AutoTopUp:
    """
    Attributes:
        status (GetApiCreditsResponse200AutoTopUpStatus):
        amount_usd (float | None):
        threshold_usd (float | None):
        monthly_limit_usd (float | None):
        charged_this_month_usd (float):
        limit_reached (bool):
    """

    status: GetApiCreditsResponse200AutoTopUpStatus
    amount_usd: float | None
    threshold_usd: float | None
    monthly_limit_usd: float | None
    charged_this_month_usd: float
    limit_reached: bool

    def to_dict(self) -> dict[str, Any]:
        status = self.status.value

        amount_usd: float | None
        amount_usd = self.amount_usd

        threshold_usd: float | None
        threshold_usd = self.threshold_usd

        monthly_limit_usd: float | None
        monthly_limit_usd = self.monthly_limit_usd

        charged_this_month_usd = self.charged_this_month_usd

        limit_reached = self.limit_reached

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "status": status,
                "amountUsd": amount_usd,
                "thresholdUsd": threshold_usd,
                "monthlyLimitUsd": monthly_limit_usd,
                "chargedThisMonthUsd": charged_this_month_usd,
                "limitReached": limit_reached,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        status = GetApiCreditsResponse200AutoTopUpStatus(d.pop("status"))

        def _parse_amount_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        amount_usd = _parse_amount_usd(d.pop("amountUsd"))

        def _parse_threshold_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        threshold_usd = _parse_threshold_usd(d.pop("thresholdUsd"))

        def _parse_monthly_limit_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        monthly_limit_usd = _parse_monthly_limit_usd(d.pop("monthlyLimitUsd"))

        charged_this_month_usd = d.pop("chargedThisMonthUsd")

        limit_reached = d.pop("limitReached")

        get_api_credits_response_200_auto_top_up = cls(
            status=status,
            amount_usd=amount_usd,
            threshold_usd=threshold_usd,
            monthly_limit_usd=monthly_limit_usd,
            charged_this_month_usd=charged_this_month_usd,
            limit_reached=limit_reached,
        )

        return get_api_credits_response_200_auto_top_up
