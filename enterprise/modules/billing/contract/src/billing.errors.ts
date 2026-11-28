/**
 * Each class is a HandledError with stable code. Every 5xx sets fault
 * explicitly; message is always customer-safe.
 */

import { HandledError, remediation } from "@langwatch/handled-error";

import type { LivePlanConflict } from "./one-live-plan.ts";
import type { BilledSeatKind } from "./stripe-prices.ts";
export { OrganizationNotFoundError } from "@langwatch/organization-contract";

const BILLING_FACTS_UNAVAILABLE_MESSAGES = {
  not_cloud: "Billing facts are only available on LangWatch Cloud",
  no_payment_provider: "No payment provider is configured, so there are no prices to read",
} as const;

/**
 * Billing's ops reads run where billing bills: LangWatch Cloud, and for the price catalogue a
 * configured payment provider. A self-hosted deployment answers this by name.
 */
export class BillingFactsUnavailableError extends HandledError {
  declare readonly code: "billing_facts_unavailable";

  constructor({ reason }: { reason: "not_cloud" | "no_payment_provider" }) {
    super("billing_facts_unavailable", BILLING_FACTS_UNAVAILABLE_MESSAGES[reason], {
      httpStatus: 403,
      fault: "customer",
      meta: { reason },
      ...remediation("billing_facts_unavailable"),
    });
    this.name = "BillingFactsUnavailableError";
  }
}

/**
 * The Stripe account holds more prices than the price facts read walks, so the catalogue would be
 * answered short; refused rather than truncated.
 */
export class BillingPriceCatalogueTooLargeError extends HandledError {
  declare readonly code: "billing_price_catalogue_too_large";

  constructor({ maxPrices }: { maxPrices: number }) {
    super(
      "billing_price_catalogue_too_large",
      `The Stripe account holds more than ${maxPrices} prices, more than the price facts read covers`,
      {
        httpStatus: 500,
        fault: "platform",
        meta: { maxPrices },
        ...remediation("billing_price_catalogue_too_large"),
      },
    );
    this.name = "BillingPriceCatalogueTooLargeError";
  }
}

/** Billing requires an email; 422 validates the account field, not auth. */
export class UserEmailRequiredError extends HandledError {
  declare readonly code: "billing_customer_email_required";

  constructor() {
    super(
      "billing_customer_email_required",
      "Billing needs an email address on this account before it can continue",
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "UserEmailRequiredError";
  }
}

/**
 * Two requests created the billing customer at once and our re-read still
 * didn't see the id. Resolves itself, which is what the
 * `subscription_sync_failed` copy says ("catches up on its own; reload").
 */
export class CustomerCreationRaceError extends HandledError {
  declare readonly code: "subscription_sync_failed";

  constructor() {
    super(
      "subscription_sync_failed",
      "Billing details are still being set up for this organization",
      { httpStatus: 500, fault: "platform" },
    );
    this.name = "CustomerCreationRaceError";
  }
}

/** Plan has no configured price on our side; 5xx because our catalog is incomplete. */
export class InvalidPlanError extends HandledError {
  declare readonly code: "billing_plan_price_missing";

  constructor(plan: string) {
    super("billing_plan_price_missing", "This plan is not available for purchase yet", {
      httpStatus: 500,
      fault: "platform",
      meta: { plan },
    });
    this.name = "InvalidPlanError";
  }
}

/** A seat count below the minimum for its kind: the seats of that kind in use. */
export class SeatQuantityBelowInUseError extends HandledError {
  declare readonly code: "seat_quantity_below_in_use";

  constructor({
    seat,
    requested,
    minimum,
  }: {
    seat: BilledSeatKind;
    requested: number;
    minimum: number;
  }) {
    const label = seat === "developer" ? "Developer seats" : "Seats";
    super("seat_quantity_below_in_use", `${label} can't go below ${minimum}`, {
      httpStatus: 422,
      fault: "customer",
      meta: { seat, requested, minimum },
    });
    this.name = "SeatQuantityBelowInUseError";
  }
}

/** A failed payment is unpaid: buying seats would charge the same card, so it waits for payment. */
export class SeatsHeldForPaymentError extends HandledError {
  declare readonly code: "seats_held_for_payment";

  constructor() {
    super("seats_held_for_payment", "A payment failed. Update the card on file to add seats.", {
      httpStatus: 402,
      fault: "customer",
    });
    this.name = "SeatsHeldForPaymentError";
  }
}

/** Seat billing not configured; platform fault, not provider. */
export class SeatBillingUnavailableError extends HandledError {
  declare readonly code: "seat_billing_unavailable";

  constructor() {
    super("seat_billing_unavailable", "Seat billing is not available", {
      httpStatus: 503,
      fault: "platform",
    });
    this.name = "SeatBillingUnavailableError";
  }
}

/** No Developer seat price is configured for this subscription's currency and interval. */
export class DeveloperSeatsUnavailableError extends HandledError {
  declare readonly code: "developer_seats_unavailable";

  constructor() {
    super("developer_seats_unavailable", "Developer seats are not sold on this plan yet", {
      httpStatus: 409,
      fault: "customer",
    });
    this.name = "DeveloperSeatsUnavailableError";
  }
}

/**
 * Another seat change or a seat line repair held the subscription's seat line for the whole wait:
 * the same code and copy as organization's seat lease.
 */
export class SeatChangeBusyError extends HandledError {
  declare readonly code: "seat_change_busy";

  constructor() {
    super("seat_change_busy", "Another seat change is in progress. Try again in a moment.", {
      httpStatus: 409,
      retryable: true,
    });
    this.name = "SeatChangeBusyError";
  }
}

/** No active subscription when one was expected; drift with the provider. */
export class NoActiveSubscriptionError extends HandledError {
  declare readonly code: "subscription_sync_failed";

  constructor() {
    super("subscription_sync_failed", "No active subscription found", {
      httpStatus: 409,
      fault: "platform",
    });
    this.name = "NoActiveSubscriptionError";
  }
}

/** Subscription unlinked from provider; never catches up on its own. */
export class SubscriptionNotLinkedError extends HandledError {
  declare readonly code: "subscription_not_linked";

  constructor() {
    super("subscription_not_linked", "This subscription isn't connected to billing yet", {
      httpStatus: 409,
      fault: "platform",
    });
    this.name = "SubscriptionNotLinkedError";
  }
}

/**
 * The organization's only active plan is a local row that never reached Stripe (an operator
 * added it), so there is no Stripe subscription to change: the seats are bought through
 * Checkout, whose completion links that row.
 */
export class SeatCheckoutRequiredError extends HandledError {
  declare readonly code: "seat_checkout_required";

  constructor() {
    super("seat_checkout_required", "Seats on this plan are bought through checkout", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("seat_checkout_required"),
    });
    this.name = "SeatCheckoutRequiredError";
  }
}

/**
 * The organization's plan is ENTERPRISE or carries limits an operator set: seats change through
 * support, never a card checkout that would replace the deal.
 */
export class SeatChangeNeedsSupportError extends HandledError {
  declare readonly code: "seat_change_needs_support";

  constructor() {
    super("seat_change_needs_support", "Seats on this plan are changed by support", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("seat_change_needs_support"),
    });
    this.name = "SeatChangeNeedsSupportError";
  }
}

/** Stripe held the seat change for payment but named no page to pay it on. */
export class SeatPaymentUnavailableError extends HandledError {
  declare readonly code: "seat_payment_unavailable";

  constructor() {
    super("seat_payment_unavailable", "The seat payment page could not be opened", {
      httpStatus: 503,
      fault: "provider",
      ...remediation("seat_payment_unavailable"),
    });
    this.name = "SeatPaymentUnavailableError";
  }
}

/**
 * Multiple subscriptions exist; refusing to guess which to change avoids
 * silently billing the wrong plan.
 */
export class AmbiguousSubscriptionError extends HandledError {
  declare readonly code: "subscription_ambiguous";

  constructor(count: number) {
    super(
      "subscription_ambiguous",
      "This account has more than one active plan, so we can't tell which one to change",
      {
        httpStatus: 409,
        fault: "platform",
        meta: { count },
        ...remediation("subscription_ambiguous"),
      },
    );
    this.name = "AmbiguousSubscriptionError";
  }
}

/**
 * Quote confirmation aged past the acceptable window; past a period boundary
 * it becomes a different bill. Reopening produces a fresh quote.
 */
export class QuoteExpiredError extends HandledError {
  declare readonly code: "billing_quote_expired";

  constructor() {
    super(
      "billing_quote_expired",
      "This quote is out of date — reopen it to see the current amount",
      { httpStatus: 409, fault: "customer" },
    );
    this.name = "QuoteExpiredError";
  }
}

/** Missing subscription line item; drift with the provider one level in. */
export class SubscriptionItemNotFoundError extends HandledError {
  declare readonly code: "subscription_sync_failed";

  constructor(item: string) {
    super(
      "subscription_sync_failed",
      "This subscription is missing a line item we needed to update",
      { httpStatus: 500, fault: "platform", meta: { item } },
    );
    this.name = "SubscriptionItemNotFoundError";
  }
}

/** Unbillable seat count; 422 puts validation on the seat input. */
export class InvalidSeatCountError extends HandledError {
  declare readonly code: "validation_error";

  constructor(count: number) {
    super("validation_error", "Seat count must be at least 1", {
      httpStatus: 422,
      fault: "customer",
      meta: {
        fieldErrors: { totalSeats: ["Enter a seat count of 1 or more."] },
        receivedSeatCount: count,
      },
    });
    this.name = "InvalidSeatCountError";
  }
}

/** Failed to create the pending subscription record; checkout never started. */
export class SubscriptionCreationFailedError extends HandledError {
  declare readonly code: "subscription_sync_failed";

  constructor() {
    super(
      "subscription_sync_failed",
      "The subscription could not be started; nothing was charged",
      { httpStatus: 500, fault: "platform" },
    );
    this.name = "SubscriptionCreationFailedError";
  }
}

/**
 * A checkout asked for on a live subscription: changing that one is the billing portal's. A
 * refused write another module asked about carries the organization and its live rows in meta.
 */
export class SubscriptionAlreadyActiveError extends HandledError {
  declare readonly code: "subscription_already_active";

  constructor(conflict?: LivePlanConflict) {
    super(
      "subscription_already_active",
      "This organization already has an active subscription; nothing was charged",
      { httpStatus: 409, fault: "customer", ...(conflict ? { meta: { ...conflict } } : {}) },
    );
    this.name = "SubscriptionAlreadyActiveError";
  }
}

/** Billing event for unknown subscription; webhook-side drift. */
export class SubscriptionRecordNotFoundError extends HandledError {
  declare readonly code: "subscription_sync_failed";

  constructor(identifier: string) {
    super("subscription_sync_failed", "No subscription record matches this billing event", {
      httpStatus: 500,
      fault: "platform",
      meta: { identifier },
    });
    this.name = "SubscriptionRecordNotFoundError";
  }
}

/**
 * Provider rejected the request; our config error, not a blip or timeout.
 */
export class UsageReportFailedError extends HandledError {
  declare readonly code: "usage_report_failed";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super("usage_report_failed", "The usage report could not be built", {
      httpStatus: 500,
      fault: "platform",
      ...options,
    });
    this.name = "UsageReportFailedError";
  }
}

/**
 * Account locked to a currency we don't price plans in; stop before writing
 * half a subscription.
 */
export class UnsupportedBillingCurrencyError extends HandledError {
  declare readonly code: "billing_currency_unsupported";

  constructor() {
    super(
      "billing_currency_unsupported",
      "This account is billed in a currency this plan isn't sold in",
      { httpStatus: 409, fault: "customer" },
    );
    this.name = "UnsupportedBillingCurrencyError";
  }
}

/**
 * Billing profile deleted on provider; terminal state requiring explicit
 * operator action to restore.
 */
export class BillingCustomerDeletedError extends HandledError {
  declare readonly code: "billing_customer_deleted";

  constructor() {
    super("billing_customer_deleted", "This account's billing profile is no longer active", {
      httpStatus: 409,
      fault: "platform",
    });
    this.name = "BillingCustomerDeletedError";
  }
}

/**
 * Provider rate-limited or unreachable; only for retryable shapes, not
 * configuration errors.
 */
export class BillingProviderUnavailableError extends HandledError {
  declare readonly code: "billing_provider_unavailable";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super("billing_provider_unavailable", "The payment provider could not be reached", {
      httpStatus: 503,
      fault: "provider",
      ...options,
    });
    this.name = "BillingProviderUnavailableError";
  }
}
