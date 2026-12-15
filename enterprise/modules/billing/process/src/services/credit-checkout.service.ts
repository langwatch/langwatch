// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import {
  AUTO_TOP_UP_TERMS_VERSION,
  AutoTopUpLimitOutOfRangeError,
  AutoTopUpThresholdOutOfRangeError,
  AutoTopUpUnavailableError,
  autoTopUpRangeOf,
  autoTopUpTermsOf,
  type AutoTopUpRequest,
  CREDIT_MAX_USD,
  CREDIT_MIN_USD,
  CreditAmountAboveMaximumError,
  CreditAmountBelowMinimumError,
  CreditsUnavailableError,
  Currency,
  creditAmountCentsOf,
  creditChargeMinorOf,
  type CreditReturnTo,
  type CreditsCheckout,
} from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";

import type { StripePaymentsChannel } from "../channels/stripe-payments.channel.ts";
import { creditCheckoutMetadataOf, creditReturnUrlsOf } from "../rules/credit-checkout.rules.ts";
import type { CustomerService } from "./customer.service.ts";
import type { StripeCustomerCurrencyService } from "./stripe-customer-currency.service.ts";

const logger = createLogger("langwatch:billing:creditCheckout");

/** The name of the one line on the checkout and its receipt. */
export const CREDIT_LINE_NAME = "LangWatch credits";

/** Whether credits are sold to this organisation: LangWatch Cloud, with a release flag on. */
export type CreditAvailability = Readonly<{
  isSaas: boolean;
  isReleased(input: { organizationId: string }): Promise<boolean>;
  /** Whether auto top-up is offered (ADR-253 decision 14); absent, it never is. */
  isAutoTopUpReleased?(input: { organizationId: string }): Promise<boolean>;
}>;

type CreditCheckoutOptions = Readonly<{
  availability: CreditAvailability;
  customers: Pick<CustomerService, "getOrCreateCustomerId">;
  customerCurrency: Pick<StripeCustomerCurrencyService, "resolve" | "getCurrency">;
  payments: Pick<StripePaymentsChannel, "createPaymentCheckoutSession">;
  publicBaseUrl: string;
}>;

/**
 * Opens the one-off Stripe checkout prepaid credits are bought through (ADR-250). Refuses by
 * name before any provider call: unavailable, below $10 or above $5,000, or an auto top-up out
 * of range or not offered. Charged in the Plan & billing currency: the customer's locked
 * currency wins over the one asked for. Ticked auto top-up saves the card (ADR-253).
 */
export class CreditCheckoutService {
  private constructor(private readonly options: CreditCheckoutOptions) {}

  static create(options: CreditCheckoutOptions): CreditCheckoutService {
    return new CreditCheckoutService(options);
  }

  async buy({
    organizationId,
    amountUsd,
    currency,
    returnTo = "billing",
    customerEmail,
    purchasedByUserId,
    autoTopUp,
  }: {
    organizationId: string;
    amountUsd: number;
    currency?: Currency;
    returnTo?: CreditReturnTo;
    customerEmail: string | null;
    purchasedByUserId?: string;
    autoTopUp?: AutoTopUpRequest;
  }): Promise<CreditsCheckout> {
    await this.assertAvailable({ organizationId });
    const amountUsdCents = creditAmountCentsOf({ amountUsd });
    if (amountUsdCents < CREDIT_MIN_USD * 100)
      throw new CreditAmountBelowMinimumError({ amountUsd });
    if (amountUsdCents > CREDIT_MAX_USD * 100)
      throw new CreditAmountAboveMaximumError({ amountUsd });
    if (autoTopUp) await this.assertAutoTopUp({ organizationId, amountUsdCents, autoTopUp });

    const { customers, customerCurrency, payments, publicBaseUrl } = this.options;
    const customerId = await customers.getOrCreateCustomerId({
      user: { email: customerEmail },
      organizationId,
    });
    const chargedCurrency = customerCurrency.getCurrency(
      await customerCurrency.resolve({
        customerId,
        organizationId,
        requestedCurrency: currency ?? Currency.USD,
      }),
    );
    const chargedAmountMinor = creditChargeMinorOf({
      amountUsd: amountUsdCents / 100,
      currency: chargedCurrency,
    });
    const thresholdUsdCents = autoTopUp
      ? creditAmountCentsOf({ amountUsd: autoTopUp.thresholdUsd })
      : 0;
    const monthlyLimitUsdCents = autoTopUp
      ? creditAmountCentsOf({ amountUsd: autoTopUp.monthlyLimitUsd })
      : 0;
    const session = await payments.createPaymentCheckoutSession({
      customerId,
      currency: chargedCurrency.toLowerCase(),
      line: { name: CREDIT_LINE_NAME, unitAmountMinor: chargedAmountMinor },
      metadata: creditCheckoutMetadataOf({
        organizationId,
        amountUsdCents,
        chargedAmountMinor,
        chargedCurrency,
        returnTo,
        ...(purchasedByUserId ? { purchasedByUserId } : {}),
        ...(autoTopUp
          ? {
              autoTopUp: {
                thresholdUsdCents,
                monthlyLimitUsdCents,
                termsVersion: AUTO_TOP_UP_TERMS_VERSION,
              },
            }
          : {}),
      }),
      ...(autoTopUp
        ? {
            saveCardForAutoTopUp: {
              termsText: autoTopUpTermsOf({
                amountUsd: amountUsdCents / 100,
                thresholdUsd: thresholdUsdCents / 100,
                monthlyLimitUsd: monthlyLimitUsdCents / 100,
                chargedCurrency,
                chargedAmountMinor,
              }),
            },
          }
        : {}),
      ...creditReturnUrlsOf({ publicBaseUrl, returnTo }),
      clientReferenceId: `credits_${organizationId}`,
    });
    if (!session.url) throw new Error("Stripe opened a credits checkout with no page");
    logger.info(
      { organizationId, checkoutSessionId: session.checkoutSessionId, amountUsdCents },
      "Credits checkout opened",
    );
    return { url: session.url };
  }

  /** Refuses an auto top-up out of range, or one not offered to this organisation. */
  private async assertAutoTopUp({
    organizationId,
    amountUsdCents,
    autoTopUp,
  }: {
    organizationId: string;
    amountUsdCents: number;
    autoTopUp: AutoTopUpRequest;
  }): Promise<void> {
    const amountUsd = amountUsdCents / 100;
    const range = autoTopUpRangeOf({ amountUsd, ...autoTopUp });
    if (range === "threshold_out_of_range") {
      throw new AutoTopUpThresholdOutOfRangeError({
        thresholdUsd: autoTopUp.thresholdUsd,
        amountUsd,
      });
    }
    if (range === "limit_out_of_range") {
      throw new AutoTopUpLimitOutOfRangeError({
        monthlyLimitUsd: autoTopUp.monthlyLimitUsd,
        amountUsd,
      });
    }
    const released = await this.options.availability.isAutoTopUpReleased?.({ organizationId });
    if (!released) throw new AutoTopUpUnavailableError();
  }

  private async assertAvailable({ organizationId }: { organizationId: string }): Promise<void> {
    const { availability } = this.options;
    if (!availability.isSaas) throw new CreditsUnavailableError({ reason: "not_cloud" });
    if (!(await availability.isReleased({ organizationId }))) {
      throw new CreditsUnavailableError({ reason: "not_released" });
    }
  }
}
