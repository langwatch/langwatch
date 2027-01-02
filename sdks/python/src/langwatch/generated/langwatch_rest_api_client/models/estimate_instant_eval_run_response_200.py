from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="EstimateInstantEvalRunResponse200")


@_attrs_define
class EstimateInstantEvalRunResponse200:
    """
    Attributes:
        rows (int): Rows the statement matches, bounded by the run's limit.
        is_rows_capped (bool): Whether the statement matches more rows than the run may judge.
        avg_tokens (int): Input tokens one judged row sends, measured from a sample.
        total_tokens (int): Input tokens the whole run would send.
        requests (int): Classifications the run would make, one per judged row.
        price_usd (float): What the run would cost you, in United States dollars, or the most it can cost when
            isPriceMaximum is true.
        is_price_maximum (bool | Unset): True when priceUsd is the most the run can cost rather than a typical price,
            for the data at the time of the estimate; left out otherwise. Send priceUsd back as confirmedMaxPriceUsd to hold
            the run to it when the data may change in between.
        free_budget_remaining_usd (float | Unset): What is left of the Instant Evals budget, in United States dollars:
            the free budget, or the monthly maximum when isFreeBudgetMonthly is true. Only present for an organization one
            of them bounds.
        is_free_budget_monthly (bool | Unset): True when freeBudgetRemainingUsd is what is left of a monthly maximum,
            which starts again on the 1st of each month (UTC); left out otherwise.
    """

    rows: int
    is_rows_capped: bool
    avg_tokens: int
    total_tokens: int
    requests: int
    price_usd: float
    is_price_maximum: bool | Unset = UNSET
    free_budget_remaining_usd: float | Unset = UNSET
    is_free_budget_monthly: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        rows = self.rows

        is_rows_capped = self.is_rows_capped

        avg_tokens = self.avg_tokens

        total_tokens = self.total_tokens

        requests = self.requests

        price_usd = self.price_usd

        is_price_maximum = self.is_price_maximum

        free_budget_remaining_usd = self.free_budget_remaining_usd

        is_free_budget_monthly = self.is_free_budget_monthly

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "rows": rows,
                "isRowsCapped": is_rows_capped,
                "avgTokens": avg_tokens,
                "totalTokens": total_tokens,
                "requests": requests,
                "priceUsd": price_usd,
            }
        )
        if is_price_maximum is not UNSET:
            field_dict["isPriceMaximum"] = is_price_maximum
        if free_budget_remaining_usd is not UNSET:
            field_dict["freeBudgetRemainingUsd"] = free_budget_remaining_usd
        if is_free_budget_monthly is not UNSET:
            field_dict["isFreeBudgetMonthly"] = is_free_budget_monthly

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        rows = d.pop("rows")

        is_rows_capped = d.pop("isRowsCapped")

        avg_tokens = d.pop("avgTokens")

        total_tokens = d.pop("totalTokens")

        requests = d.pop("requests")

        price_usd = d.pop("priceUsd")

        is_price_maximum = d.pop("isPriceMaximum", UNSET)

        free_budget_remaining_usd = d.pop("freeBudgetRemainingUsd", UNSET)

        is_free_budget_monthly = d.pop("isFreeBudgetMonthly", UNSET)

        estimate_instant_eval_run_response_200 = cls(
            rows=rows,
            is_rows_capped=is_rows_capped,
            avg_tokens=avg_tokens,
            total_tokens=total_tokens,
            requests=requests,
            price_usd=price_usd,
            is_price_maximum=is_price_maximum,
            free_budget_remaining_usd=free_budget_remaining_usd,
            is_free_budget_monthly=is_free_budget_monthly,
        )

        return estimate_instant_eval_run_response_200
