// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** The auto top-up service over memory twins, with hooks that fail, miss or race one write. */
import { AUTO_TOP_UP_TERMS_VERSION } from "@langwatch/enterprise-billing-contract";
import { Temporal, type Instant } from "@langwatch/time";

import { MemoryStripeInvoicesChannel } from "../../channels/memory/memory.stripe-invoices.channel.ts";
import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import type { CreditAutoTopUpRepository } from "../../repositories/credit-auto-top-up.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryCreditAutoTopUpRepository } from "../../repositories/memory/memory.credit-auto-top-up.repository.ts";
import { autoTopUpInvoiceMetadataOf } from "../../rules/credit-auto-top-up.rules.ts";
import type { CreditCheckoutMetadata } from "../../rules/credit-checkout.rules.ts";
import type { CreditsPaymentAlert } from "../billing-usage-notice.service.ts";
import type { AutoTopUpMail } from "../credit-auto-top-up-notice.service.ts";
import {
  CreditAutoTopUpService,
  type AutoTopUpRecorded,
  type AutoTopUpRecordInput,
} from "../credit-auto-top-up.service.ts";

export const ORG = "org_acme";
export const CUSTOMER = "cus_acme";
export const NANO_PER_USD = 1_000_000_000;
export const START = Temporal.Instant.from("2026-12-15T10:00:00Z");

export const CHECKOUT: CreditCheckoutMetadata = {
  purpose: "langwatch_credits",
  organizationId: ORG,
  amountUsdCents: 2500,
  chargedAmountMinor: 2500,
  chargedCurrency: "USD",
  returnTo: "billing",
  purchasedByUserId: "user_ana",
  autoTopUpThresholdUsdCents: 500,
  autoTopUpMonthlyLimitUsdCents: 10_000,
  autoTopUpTermsVersion: AUTO_TOP_UP_TERMS_VERSION,
};

type Write = keyof CreditAutoTopUpRepository;

/** The memory repository, with one write made to fail, miss or race once, as Postgres could. */
function withFaults(repository: MemoryCreditAutoTopUpRepository) {
  const failing = new Set<Write>();
  const refusing = new Set<Write>();
  const before = new Map<Write, () => Promise<unknown>>();
  const agreements = new Proxy(repository, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      const first = before.get(property as Write);
      if (first) {
        before.delete(property as Write);
        return async (...args: unknown[]) => {
          await first();
          return value.apply(target, args);
        };
      }
      if (failing.delete(property as Write)) {
        return async () => {
          throw new Error(`${String(property)} failed`);
        };
      }
      if (refusing.delete(property as Write)) return async () => false;
      return value.bind(target);
    },
  });
  return {
    agreements,
    failOnce: (write: Write) => failing.add(write),
    /** The next conditional write finds its row changed by someone else and answers false. */
    missOnce: (write: Write) => refusing.add(write),
    /** Runs `step` just before the next call of `write`, as a racing delivery would. */
    beforeOnce: (write: Write, step: () => Promise<unknown>) => before.set(write, step),
  };
}

type WorldState = {
  released: boolean;
  balanceUsd: number | null;
  now: Instant;
  recordedAs: Pick<AutoTopUpRecorded, "reversal">;
  balanceSequence: number[];
  mailFailures: number;
};

/** The service's flag, balance, recorder, mailer and alerts, answering from `state`. */
function doublesOf(state: WorldState) {
  const recorded: AutoTopUpRecordInput[] = [];
  const purchasedAtByInvoice = new Map<string, Instant>();
  const mails: AutoTopUpMail[] = [];
  const alerts: CreditsPaymentAlert[] = [];
  return {
    recorded,
    mails,
    alertsSent: alerts,
    released: async () => state.released,
    balance: async () => {
      const usd = state.balanceSequence.shift() ?? state.balanceUsd;
      return { balanceNanoUsd: usd === null ? null : Math.round(usd * NANO_PER_USD) };
    },
    recordTopUp: async (input: AutoTopUpRecordInput) => {
      recorded.push(input);
      // Once per invoice, as the recorder: a replay answers the first record's time.
      const purchasedAt = purchasedAtByInvoice.get(input.stripeInvoiceId) ?? state.now;
      purchasedAtByInvoice.set(input.stripeInvoiceId, purchasedAt);
      return { ...state.recordedAs, purchasedAt };
    },
    mail: async (mail: AutoTopUpMail) => {
      if (state.mailFailures > 0) {
        state.mailFailures--;
        throw new Error("mail refused");
      }
      mails.push(mail);
    },
    alerts: {
      sendSlackCreditsPayment: async (alert: CreditsPaymentAlert) => {
        alerts.push(alert);
      },
    },
  };
}

export function world({
  released = true,
  balanceUsd = 4.2,
}: { released?: boolean; balanceUsd?: number | null } = {}) {
  const store = MemoryBillingStore.create();
  const repository = MemoryCreditAutoTopUpRepository.create(store);
  const { agreements, failOnce, missOnce, beforeOnce } = withFaults(repository);
  const invoices = MemoryStripeInvoicesChannel.create();
  const payments = MemoryStripePaymentsChannel.create();
  const state = {
    released,
    balanceUsd,
    now: START as Instant,
    recordedAs: { reversal: "none" } as Pick<AutoTopUpRecorded, "reversal">,
    /** Balances the next reads answer, in order, before `balanceUsd` again. */
    balanceSequence: [] as number[],
    /** Emails the mailer refuses before it sends again. */
    mailFailures: 0,
  };
  const { recorded, mails, alertsSent: alerts, ...doubles } = doublesOf(state);
  const service = CreditAutoTopUpService.create({
    agreements,
    invoices,
    payments,
    ...doubles,
    publicBaseUrl: "https://app.example.test",
    now: () => state.now,
  });
  payments.saveCard({
    paymentIntentId: "pi_checkout",
    card: { paymentMethodId: "pm_visa", brand: "visa", last4: "4242" },
  });
  const turnOn = (
    checkout: Partial<CreditCheckoutMetadata> = {},
    session = "cs_1",
    agreedAt: Instant = state.now,
    shownTerms: string | null = null,
  ) =>
    service.agreementPaid({
      agreedAt,
      shownTerms,
      checkout: { ...CHECKOUT, ...checkout },
      checkoutSessionId: session,
      paymentIntentId: "pi_checkout",
      customerId: CUSTOMER,
    });
  const advance = (duration: Parameters<Instant["add"]>[0]) => {
    state.now = state.now.add(duration);
  };
  return {
    service,
    store,
    invoices,
    payments,
    recorded,
    mails,
    alerts,
    state,
    turnOn,
    advance,
    failOnce,
    missOnce,
    beforeOnce,
  };
}

/** The invoice.paid a top-up's page sends, for the store's attempt `index`. */
export function paidOnPage({ world: { service, store }, index }: { world: World; index: number }) {
  const attempt = store.autoTopUpAttempts[index];
  if (!attempt) throw new Error(`no attempt ${index}`);
  return service.topUpInvoicePaid({
    eventId: `evt_paid_${index}`,
    invoiceId: attempt.stripeInvoiceId ?? "",
    paymentIntentId: null,
    metadata: autoTopUpInvoiceMetadataOf({ attempt }),
  });
}
export type World = ReturnType<typeof world>;
