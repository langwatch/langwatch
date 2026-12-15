// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { Instant } from "@langwatch/time";

/**
 * One "your credits payment did not go through" email per failed checkout (ADR-250 decision 14).
 * The claim is taken before sending, so a redelivered webhook finds it and sends nothing.
 */
export abstract class CreditPaymentFailureNoticeRepository {
  /** True for the first claim on the checkout session, false for every later one. */
  abstract claim(input: {
    organizationId: string;
    stripeCheckoutSessionId: string;
    at: Instant;
  }): Promise<boolean>;
}
