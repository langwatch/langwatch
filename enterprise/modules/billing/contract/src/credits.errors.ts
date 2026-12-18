// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** The refusals of buying prepaid credits (ADR-250, specs/credits.feature). */
import { HandledError, remediation } from "@langwatch/handled-error";

import {
  AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD,
  AUTO_TOP_UP_THRESHOLD_MIN_USD,
} from "./credits-auto-top-up.ts";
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

/** An auto top-up threshold below $5 or above the amount it adds (ADR-253 decision 6). */
export class AutoTopUpThresholdOutOfRangeError extends HandledError {
  declare readonly code: "auto_top_up_threshold_out_of_range";

  constructor({ thresholdUsd, amountUsd }: { thresholdUsd: number; amountUsd: number }) {
    super(
      "auto_top_up_threshold_out_of_range",
      `The auto top-up threshold runs from $${AUTO_TOP_UP_THRESHOLD_MIN_USD} up to the amount added`,
      {
        httpStatus: 422,
        fault: "customer",
        meta: { thresholdUsd, minimumUsd: AUTO_TOP_UP_THRESHOLD_MIN_USD, maximumUsd: amountUsd },
        ...remediation("auto_top_up_threshold_out_of_range"),
      },
    );
    this.name = "AutoTopUpThresholdOutOfRangeError";
  }
}

/** A monthly limit below the amount one top-up adds, or above $50,000 (ADR-253 decision 7). */
export class AutoTopUpLimitOutOfRangeError extends HandledError {
  declare readonly code: "auto_top_up_limit_out_of_range";

  constructor({ monthlyLimitUsd, amountUsd }: { monthlyLimitUsd: number; amountUsd: number }) {
    super(
      "auto_top_up_limit_out_of_range",
      `The auto top-up monthly limit runs from the amount added up to $${AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD}`,
      {
        httpStatus: 422,
        fault: "customer",
        meta: {
          monthlyLimitUsd,
          minimumUsd: amountUsd,
          maximumUsd: AUTO_TOP_UP_MONTHLY_LIMIT_MAX_USD,
        },
        ...remediation("auto_top_up_limit_out_of_range"),
      },
    );
    this.name = "AutoTopUpLimitOutOfRangeError";
  }
}

/** Auto top-up is offered where its release flag is on for the organisation (ADR-253 decision 14). */
export class AutoTopUpUnavailableError extends HandledError {
  declare readonly code: "auto_top_up_unavailable";

  constructor() {
    super("auto_top_up_unavailable", "Auto top-up is not available for this organization yet", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("auto_top_up_unavailable"),
    });
    this.name = "AutoTopUpUnavailableError";
  }
}
