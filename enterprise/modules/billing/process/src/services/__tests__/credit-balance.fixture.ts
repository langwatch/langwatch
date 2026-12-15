// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The credits service over memory purchases and a memory spend ledger, with the organisation's
 * billing state, acceptance, plan and clock a test moves (ADR-250).
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { CREDIT_EXPIRY_MONTHS, type Currency } from "@langwatch/enterprise-billing-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type { SpendSumsByRequestTypeQuery } from "../../repositories/billing-gateway-spend.repository.ts";
import type { BillingReportOrganizationLookup } from "../../repositories/billing-report-organization.repository.ts";
import { MemoryBillingGatewaySpendRepository } from "../../repositories/memory/memory.billing-gateway-spend.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryCreditPurchaseRepository } from "../../repositories/memory/memory.credit-purchase.repository.ts";
import type { PriceLine } from "../../rules/price-line.rules.ts";
import { CreditBalanceService } from "../credit-balance.service.ts";

export const ORG = "org_1";
export const PROJECT = "project_1";
export const DOLLAR_NANO_USD = 1_000_000_000;

/** A usage-billed organisation as the report's lookup answers it. */
export const USAGE_BILLED: BillingReportOrganizationLookup = {
  outcome: "usage_billed",
  organization: {
    id: ORG,
    stripeCustomerId: "cus_1",
    subscriptions: [{ id: "sub_1" }],
    contract: "cloud",
    growthSeatPeriods: [{ startMs: null, endMs: null }],
  },
};
/** A PII price line on the subscription since the epoch, so the bill can charge every row. */
const LINE_SINCE_EPOCH: PriceLine = { carried: true, addedAtMs: 0 };

export const NOT_USAGE_BILLED: BillingReportOrganizationLookup = { outcome: "not_usage_billed" };

export const instantOf = (ms: number): Instant => Temporal.Instant.fromEpochMilliseconds(ms);

export function creditsWorld({
  nowMs,
  lookup = NOT_USAGE_BILLED,
  acceptedAtMs = 0,
  plan = { type: "FREE", free: true },
  detectedCurrency = "USD",
  ranOut,
}: {
  nowMs: number;
  lookup?: BillingReportOrganizationLookup;
  acceptedAtMs?: number | null;
  plan?: { type: string; free: boolean };
  detectedCurrency?: Currency;
  ranOut?: (input: { organizationId: string }) => Promise<void>;
}) {
  const store = MemoryBillingStore.create();
  const purchases = MemoryCreditPurchaseRepository.create(store);
  const ledger = MemoryBillingGatewaySpendRepository.create(store);
  const rowReads: SpendSumsByRequestTypeQuery[] = [];
  /** How many rows or sums each spend read answered. */
  const answeredSizes: number[] = [];
  const state = {
    nowMs,
    lookup,
    acceptedAtMs,
    plan,
    ledgerFails: false,
    purchasesFails: false,
    lookupFails: false,
    /** The subscription's PII price line: carried since the epoch unless a test moves it. */
    piiLine: LINE_SINCE_EPOCH,
    piiLineFails: false,
  };
  const credits = CreditBalanceService.create({
    findPurchases: async (input) => {
      if (state.purchasesFails) throw new Error("Postgres is unreachable");
      return purchases.findByOrganization(input);
    },
    isSpendSourceAvailable: () => ledger.isSpendSourceAvailable(),
    listProjectIds: async () => [PROJECT],
    findPiiRedactionModelAcceptedAtMs: async () => state.acceptedAtMs,
    findSpendSumsByRequestType: async (input) => {
      rowReads.push(input);
      if (state.ledgerFails) throw new Error("ClickHouse is unreachable");
      const answered = await ledger.findSpendSumsByRequestType(input);
      answeredSizes.push(answered.length);
      return answered;
    },
    getOrganizationForBilling: async () => {
      if (state.lookupFails) throw new Error("Postgres is unreachable");
      return state.lookup;
    },
    findPiiPriceLine: async () => {
      if (state.piiLineFails) throw new Error("Stripe is unreachable");
      return state.piiLine;
    },
    getActivePlan: async () => state.plan,
    detectCurrency: () => detectedCurrency,
    now: () => instantOf(state.nowMs),
    ...(ranOut ? { ranOut } : {}),
  });

  return {
    store,
    state,
    credits,
    purchases,
    rowReads,
    answeredSizes,
    ledger,
    /** Records a paid purchase at our clock `atMs`, expiring 12 calendar months later. */
    async buy({
      usd,
      atMs,
      intent,
      paysStrict = true,
    }: {
      usd: number;
      atMs: number;
      intent?: string;
      /** Whether release_strict_credits was on at checkout (ADR-252 v3). */
      paysStrict?: boolean;
    }) {
      const purchasedAt = instantOf(atMs);
      const { purchase } = await purchases.recordPaid({
        organizationId: ORG,
        amountUsdCents: Math.round(usd * 100),
        chargedAmountMinor: Math.round(usd * 100),
        chargedCurrency: "USD",
        stripeCheckoutSessionId: `cs_${atMs}_${usd}`,
        stripePaymentIntentId: intent ?? `pi_${atMs}_${usd}`,
        stripeInvoiceId: null,
        purchasedByUserId: null,
        paysStrict,
        purchasedAt,
        expiresAt: purchasedAt
          .toZonedDateTimeISO("UTC")
          .add({ months: CREDIT_EXPIRY_MONTHS })
          .toInstant(),
      });
      return purchase;
    },
    /** One confirmed `pii_redaction` row in the ledger. */
    spend({
      requestId,
      atMs,
      usd,
      requestType = PII_REDACTION_REQUEST_TYPE,
    }: {
      requestId: string;
      atMs: number;
      usd: number;
      requestType?: string;
    }) {
      store.gatewaySpend.push({
        tenantId: PROJECT,
        requestId,
        requestType,
        status: "confirmed",
        costNanoUsd: Math.round(usd * DOLLAR_NANO_USD),
        occurredAtMs: atMs,
      });
    },
  };
}
