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
   * Null when nothing fixes one: no Stripe customer, a deleted one, one never invoiced, or a
   * currency we sell in neither of. A failed Stripe read throws, so no caller guesses dollars.
   */
  async currencyOf({
    organizationId,
    planType,
  }: {
    organizationId: string;
    planType: string;
  }): Promise<CurrencyType | null> {
    const growth = parseGrowthSeatPlanType(planType);
    if (growth) return growth.currency;

    const customerId = await this.deps.organizations.findStripeCustomerId(organizationId);
    if (!customerId) return null;

    const customer = await this.#customerOf({ customerId });
    if (customer.deleted) return null;
    const fixed = customer.currency?.toUpperCase();
    return Object.values(Currency).find((currency) => currency === fixed) ?? null;
  }

  async #customerOf({ customerId }: { customerId: string }): Promise<StripeCustomer> {
    try {
      return await this.deps.customers.getCustomer({ customerId });
    } catch (error) {
      throw this.deps.stripeErrors.translate(error);
    }
  }
}
