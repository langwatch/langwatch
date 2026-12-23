/**
 * The currency an organization is really billed in: its Growth plan's, else the one Stripe holds
 * its customer to, which covers the tiered and Enterprise plans that name none.
 * Spec: enterprise/modules/billing/specs/billing.feature
 */
import {
  Currency,
  type Currency as CurrencyType,
  parseGrowthSeatPlanType,
} from "@langwatch/enterprise-billing-contract";

import type {
  StripeCustomer,
  StripeCustomersChannel,
} from "../channels/stripe-customers.channel.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type { StripeErrorTranslator } from "./stripe-error-translator.service.ts";

/** `not_fixed`: nothing decides one yet, or Stripe holds the customer to one we do not sell in. */
export type BilledCurrency =
  | Readonly<{ kind: "fixed"; currency: CurrencyType }>
  | Readonly<{ kind: "not_fixed" }>;

const NOT_FIXED: BilledCurrency = { kind: "not_fixed" };

type BilledCurrencyDependencies = {
  customers: Pick<StripeCustomersChannel, "getCustomer">;
  organizations: Pick<BillingAccountFactsRepository, "findStripeCustomerId">;
  stripeErrors: StripeErrorTranslator;
};

export class BilledCurrencyService {
  static create(input: BilledCurrencyDependencies): BilledCurrencyService {
    return new BilledCurrencyService(input);
  }

  private constructor(private readonly deps: BilledCurrencyDependencies) {}

  /**
   * `not_fixed` without a Stripe customer, or when it is deleted, never invoiced or held to a
   * currency we do not sell in. A failed Stripe read throws, so no caller guesses dollars.
   */
  async getBilledCurrency({
    organizationId,
    planType,
  }: {
    organizationId: string;
    planType: string;
  }): Promise<BilledCurrency> {
    const growth = parseGrowthSeatPlanType(planType);
    if (growth) return { kind: "fixed", currency: growth.currency };

    const customerId = await this.deps.organizations.findStripeCustomerId(organizationId);
    if (!customerId) return NOT_FIXED;

    const customer = await this.#customerOf({ customerId });
    if (customer.deleted) return NOT_FIXED;
    const held = customer.currency?.toUpperCase();
    const currency = Object.values(Currency).find((sold) => sold === held);
    return currency ? { kind: "fixed", currency } : NOT_FIXED;
  }

  async #customerOf({ customerId }: { customerId: string }): Promise<StripeCustomer> {
    try {
      return await this.deps.customers.getCustomer({ customerId });
    } catch (error) {
      throw this.deps.stripeErrors.translate(error);
    }
  }
}
