// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** The refusals of buying prepaid credits (ADR-250, specs/credits.feature). */
import { HandledError, remediation } from "@langwatch/handled-error";

import { CREDIT_MAX_USD, CREDIT_MIN_USD } from "./credits.ts";

/** A purchase below the smallest one sold. */
export class CreditAmountBelowMinimumError extends HandledError {
  declare readonly code: "credit_amount_below_minimum";

  constructor({ amountUsd }: { amountUsd: number }) {
    super("credit_amount_below_minimum", `Credits are sold from $${CREDIT_MIN_USD}`, {
      httpStatus: 422,
      fault: "customer",
      meta: { amountUsd, minimumUsd: CREDIT_MIN_USD },
      ...remediation("credit_amount_below_minimum"),
    });
    this.name = "CreditAmountBelowMinimumError";
  }
}

/** A purchase above the largest one sold. */
export class CreditAmountAboveMaximumError extends HandledError {
  declare readonly code: "credit_amount_above_maximum";

  constructor({ amountUsd }: { amountUsd: number }) {
    super("credit_amount_above_maximum", `Credits are sold up to $${CREDIT_MAX_USD} at a time`, {
      httpStatus: 422,
      fault: "customer",
      meta: { amountUsd, maximumUsd: CREDIT_MAX_USD },
      ...remediation("credit_amount_above_maximum"),
    });
    this.name = "CreditAmountAboveMaximumError";
  }
}

const CREDITS_UNAVAILABLE_MESSAGES = {
  not_released: "Prepaid credits are not available for this organization yet",
  not_cloud: "Prepaid credits are only sold on LangWatch Cloud",
} as const;

/** Credits are sold where the release flag is on for the organisation, on LangWatch Cloud. */
export class CreditsUnavailableError extends HandledError {
  declare readonly code: "credits_unavailable";

  constructor({ reason }: { reason: "not_released" | "not_cloud" }) {
    super("credits_unavailable", CREDITS_UNAVAILABLE_MESSAGES[reason], {
      httpStatus: 403,
      fault: "customer",
      meta: { reason },
      ...remediation("credits_unavailable"),
    });
    this.name = "CreditsUnavailableError";
  }
}
