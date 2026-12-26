from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_credits_response_200_payer import GetApiCreditsResponse200Payer

if TYPE_CHECKING:
    from ..models.get_api_credits_response_200_auto_top_up import GetApiCreditsResponse200AutoTopUp


T = TypeVar("T", bound="GetApiCreditsResponse200")


@_attrs_define
class GetApiCreditsResponse200:
    """
    Attributes:
        available (bool):
        balance_usd (float):
        running_low (bool):
        payer (GetApiCreditsResponse200Payer):
        spent_from_credits_this_month_usd (float):
        auto_top_up (GetApiCreditsResponse200AutoTopUp):
    """

    available: bool
    balance_usd: float
    running_low: bool
    payer: GetApiCreditsResponse200Payer
    spent_from_credits_this_month_usd: float
    auto_top_up: GetApiCreditsResponse200AutoTopUp

    def to_dict(self) -> dict[str, Any]:
        available = self.available

        balance_usd = self.balance_usd

        running_low = self.running_low

        payer = self.payer.value

        spent_from_credits_this_month_usd = self.spent_from_credits_this_month_usd

        auto_top_up = self.auto_top_up.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "available": available,
                "balanceUsd": balance_usd,
                "runningLow": running_low,
                "payer": payer,
                "spentFromCreditsThisMonthUsd": spent_from_credits_this_month_usd,
                "autoTopUp": auto_top_up,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_credits_response_200_auto_top_up import GetApiCreditsResponse200AutoTopUp

        d = dict(src_dict)
        available = d.pop("available")

        balance_usd = d.pop("balanceUsd")

        running_low = d.pop("runningLow")

        payer = GetApiCreditsResponse200Payer(d.pop("payer"))

        spent_from_credits_this_month_usd = d.pop("spentFromCreditsThisMonthUsd")

        auto_top_up = GetApiCreditsResponse200AutoTopUp.from_dict(d.pop("autoTopUp"))

        get_api_credits_response_200 = cls(
            available=available,
            balance_usd=balance_usd,
            running_low=running_low,
            payer=payer,
            spent_from_credits_this_month_usd=spent_from_credits_this_month_usd,
            auto_top_up=auto_top_up,
        )

        return get_api_credits_response_200
