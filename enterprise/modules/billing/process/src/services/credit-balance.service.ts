// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Prepaid credits read from billing's purchases and the one billable-spend read (ADR-250): the
 * balance, who pays, the credit-paid part of a report window and the Credits box. Allocation is
 * recomputed on every read (decision 4); an organisation with no purchase reads no spend rows.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  CREDIT_RUNNING_LOW_USD,
  type CreditPayerRead,
  type CreditPlanLabel,
  type CreditPurchaseView,
  type CreditsSummary,
  type Currency,
  type CurrencyRequest,
  NANO_USD_PER_CENT,
  parseGrowthSeatPlanType,
} from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type {
  BillingGatewaySpendSum,
  SpendSumsByRequestTypeQuery,
} from "../repositories/billing-gateway-spend.repository.ts";
import type { BillingReportOrganizationLookup } from "../repositories/billing-report-organization.repository.ts";
import type { CreditPurchaseRecord } from "../repositories/credit-purchase.repository.ts";
import { billingMonthOf } from "../rules/billing-month.rules.ts";
import {
  allocateCredits,
  type CreditAllocation,
  type CreditAllocationPurchase,
  creditAllocationPurchaseOf,
  creditBalanceNanoUsdAt,
  creditPurchaseStatusAt,
  creditRowsReadStart,
  creditSpendInWindow,
  type CreditSpendRow,
  isCreditUsableAt,
} from "../rules/credit-allocation.rules.ts";
import { creditPayerOf } from "../rules/credit-payer.rules.ts";
import { billingMonthWindowMs } from "../rules/instant-eval-meter.rules.ts";
import { isLinePayableAt, type PriceLine } from "../rules/price-line.rules.ts";
import { usageBilledOf } from "../rules/usage-billed.rules.ts";

const logger = createLogger("langwatch:billing:credits");

const DAY_MS = 86_400_000;
const EXPIRING_SOON_MS = 30 * DAY_MS;

/** The peers the credits read goes through, each one operation wide. */
interface CreditBalancePeers {
  findPurchases(input: { organizationId: string }): Promise<CreditPurchaseRecord[]>;
  /** Whether this deployment has the ledger spend is read from. */
  isSpendSourceAvailable(): boolean;
  /** Every project of the organization, archived ones included. */
  listProjectIds(input: { organizationId: string }): Promise<readonly string[]>;
  /** When an organization admin accepted the Strict price; spend before it is never billable. */
  findPiiRedactionModelAcceptedAtMs(input: { organizationId: string }): Promise<number | null>;
  findSpendSumsByRequestType(input: SpendSumsByRequestTypeQuery): Promise<BillingGatewaySpendSum[]>;
  /** The monthly report's organization read: whether the organization is usage-billed. */
  getOrganizationForBilling(organizationId: string): Promise<BillingReportOrganizationLookup>;
  /** The customer's PII price line as the monthly report reads it (ADR-201 decision 15). */
  findPiiPriceLine(input: { stripeCustomerId: string; atMs: number }): Promise<PriceLine>;
  /** The plan Plan & billing shows, for its label and its currency. */
  getActivePlan(organizationId: string): Promise<{ type: string; free: boolean }>;
  /** The reader's currency where no Growth plan names one. */
  detectCurrency(request: CurrencyRequest | undefined): Currency;
  /** Told when nobody pays for an organization with purchases; absent, nobody is told. */
  ranOut?(input: { organizationId: string }): Promise<void>;
  now?: () => Instant;
}

/** The credit-paid part of a report window, or `no_credits` when no purchase could pay in it. */
export type CreditSpendInWindow =
  | { outcome: "no_credits" }
  | { outcome: "allocated"; billableNanoUsd: number; creditPaidNanoUsd: number };

/** One allocation over the rows a window needs, with the purchases it ran over. */
type CreditLedger = CreditAllocation &
  Readonly<{ purchases: readonly CreditAllocationPurchase[]; rows: readonly CreditSpendRow[] }>;

/** Dollars to two decimals, rounded down: what is left or spent is never overstated. */
const usdOf = (nanoUsd: number): number =>
  Math.floor(Math.max(nanoUsd, 0) / NANO_USD_PER_CENT) / 100;

export class CreditBalanceService {
  private readonly now: () => Instant;

  private constructor(private readonly peers: CreditBalancePeers) {
    this.now = peers.now ?? nowInstant;
  }

  static create(peers: CreditBalancePeers): CreditBalanceService {
    return new CreditBalanceService(peers);
  }

  /**
   * Who pays for a billable Strict check now, with no side effect. A failed balance read is
   * `monthly_bill` for a usage-billed organization and `unknown` otherwise, never free
   * (decision 8). It throws only when the organization lookup itself fails.
   */
  async getCreditPayer({ organizationId }: { organizationId: string }): Promise<CreditPayerRead> {
    const balanceNanoUsd = await this.#balanceNanoUsd({ organizationId }).catch(
      (error: unknown) => {
        logger.error({ organizationId, error }, "could not read the credit balance");
        return null;
      },
    );
    if (balanceNanoUsd !== null && balanceNanoUsd > 0) {
      return { payer: "credits", balanceNanoUsd };
    }
    const { monthlyBillPays } = await this.#billing({ organizationId });
    return {
      payer: creditPayerOf({ balanceNanoUsd, usageBilled: monthlyBillPays }),
      balanceNanoUsd,
    };
  }

  /**
   * Strict routing found nobody paying: the one credits ran out email goes, when the payer read
   * again answers `none`. Never throws.
   */
  async noticeRanOut({ organizationId }: { organizationId: string }): Promise<void> {
    try {
      const { payer } = await this.getCreditPayer({ organizationId });
      if (payer === "none") await this.peers.ranOut?.({ organizationId });
    } catch (error) {
      logger.error({ organizationId, error }, "could not send the credits ran out notice");
    }
  }

  /**
   * The billable spend in a report window [fromMs, toMs) and the part credits paid, from one
   * allocation over the rows since the read start; `no_credits` reads no row at all.
   */
  async findCreditSpendInWindow({
    organizationId,
    fromMs,
    toMs,
  }: {
    organizationId: string;
    fromMs: number;
    toMs: number;
  }): Promise<CreditSpendInWindow> {
    const records = await this.peers.findPurchases({ organizationId });
    const ledger = await this.#ledger({ organizationId, records, fromMs, toMs });
    if (ledger === "no_credits") return { outcome: "no_credits" };
    return { outcome: "allocated", ...creditSpendInWindow({ ...ledger, fromMs, toMs }) };
  }

  /**
   * The Credits box. `available` is the caller's answer (release flag and Cloud), read through
   * billing's flag binding. Purchases are listed newest first.
   */
  async summary({
    organizationId,
    available,
    request,
  }: {
    organizationId: string;
    available: boolean;
    request?: CurrencyRequest;
  }): Promise<CreditsSummary> {
    const now = this.now();
    const nowMs = now.epochMilliseconds;
    const month = billingMonthWindowMs(billingMonthOf({ now }));
    const records = await this.peers.findPurchases({ organizationId });
    const [ledger, plan, { usageBilled, monthlyBillPays }] = await Promise.all([
      this.#ledger({
        organizationId,
        records,
        fromMs: Math.min(month.fromMs, nowMs),
        toMs: Infinity,
      }),
      this.peers.getActivePlan(organizationId),
      this.#billing({ organizationId }),
    ]);
    // No purchase could pay this month: nothing is allocated, and none of them has money usable now.
    const allocated: CreditLedger =
      ledger === "no_credits" ? unallocated(records.map(creditAllocationPurchaseOf)) : ledger;
    const leftOf = (purchase: CreditAllocationPurchase) =>
      isCreditUsableAt({ purchase, atMs: nowMs })
        ? (allocated.remainingNanoUsdByPurchase.get(purchase.id) ?? 0)
        : 0;
    const balanceNanoUsd = creditBalanceNanoUsdAt({ ...allocated, atMs: nowMs });
    const balanceUsd = usdOf(balanceNanoUsd);

    return {
      available,
      balanceUsd,
      runningLow: balanceNanoUsd > 0 && balanceUsd <= CREDIT_RUNNING_LOW_USD,
      payer: creditPayerOf({ balanceNanoUsd, usageBilled: monthlyBillPays }),
      planLabel: planLabelOf({ usageBilled, free: plan.free }),
      currency: parseGrowthSeatPlanType(plan.type)?.currency ?? this.peers.detectCurrency(request),
      spentFromCreditsThisMonthUsd: usdOf(
        creditSpendInWindow({ ...allocated, fromMs: month.fromMs, toMs: Infinity })
          .creditPaidNanoUsd,
      ),
      expiringIn30DaysUsd: usdOf(
        allocated.purchases
          .filter(({ expiresAtMs }) => expiresAtMs <= nowMs + EXPIRING_SOON_MS)
          .reduce((sum, purchase) => sum + leftOf(purchase), 0),
      ),
      purchases: records.toReversed().map((record) => {
        const purchase = creditAllocationPurchaseOf(record);
        const remainingNanoUsd = allocated.remainingNanoUsdByPurchase.get(purchase.id) ?? 0;
        const status = creditPurchaseStatusAt({ purchase, remainingNanoUsd, atMs: nowMs });
        // An expired purchase names what it left unused; every other row what it can still pay.
        return purchaseViewOf({
          record,
          remainingNanoUsd: status === "expired" ? remainingNanoUsd : leftOf(purchase),
          status,
        });
      }),
    };
  }

  /** The balance now; zero without a purchase that is still alive, reading no row then. */
  async #balanceNanoUsd({ organizationId }: { organizationId: string }): Promise<number> {
    const nowMs = this.now().epochMilliseconds;
    const records = await this.peers.findPurchases({ organizationId });
    const ledger = await this.#ledger({ organizationId, records, fromMs: nowMs, toMs: Infinity });
    if (ledger === "no_credits") return 0;
    return creditBalanceNanoUsdAt({ ...ledger, atMs: nowMs });
  }

  /**
   * Whether the organization is usage-billed, and whether its bill can charge Strict now: a PII
   * price line is on the subscription (owner, 2026-12-14). A line that cannot be read counts as
   * there, as a failed balance read does (decision 8).
   */
  async #billing({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ usageBilled: boolean; monthlyBillPays: boolean }> {
    const verdict = usageBilledOf({
      lookup: await this.peers.getOrganizationForBilling(organizationId),
    });
    if (!verdict.usageBilled) return { usageBilled: false, monthlyBillPays: false };
    const atMs = this.now().epochMilliseconds;
    const { stripeCustomerId } = verdict.organization;
    const monthlyBillPays = await this.peers
      .findPiiPriceLine({ stripeCustomerId, atMs })
      .then((line) => isLinePayableAt({ line, atMs }))
      .catch((error: unknown) => {
        logger.error({ organizationId, error }, "could not read the PII price line");
        return true;
      });
    return { usageBilled: true, monthlyBillPays };
  }

  /**
   * Allocation over every purchase bought before `toMs`, with the billable rows from the earlier
   * of the read start and `fromMs` (never before the acceptance) to `toMs`; `no_credits` when no
   * purchase could pay in the window.
   */
  async #ledger({
    organizationId,
    records,
    fromMs,
    toMs,
  }: {
    organizationId: string;
    records: readonly CreditPurchaseRecord[];
    fromMs: number;
    toMs: number;
  }): Promise<CreditLedger | "no_credits"> {
    const purchases = records
      .map(creditAllocationPurchaseOf)
      .filter(({ purchasedAtMs }) => purchasedAtMs < toMs);
    const start = creditRowsReadStart({ purchases, fromMs, toMs });
    if (start.outcome === "none") return "no_credits";
    // The window's own rows are read too: its billable total counts spend from before a purchase.
    const rows = await this.#billableRows({
      organizationId,
      fromMs: Math.min(start.fromMs, fromMs),
      toMs,
      edgesMs: allocationEdgesMs({ purchases, fromMs, toMs }),
    });
    return { ...allocateCredits({ purchases, rows }), purchases, rows };
  }

  /**
   * The one billable-spend read (ADR-250 decision 3): priced, confirmed `pii_redaction` spend from
   * the later of `fromMs` and the acceptance, one sum per stretch between `edgesMs` (decision 4).
   * With no acceptance nothing is billable.
   */
  async #billableRows({
    organizationId,
    fromMs,
    toMs,
    edgesMs,
  }: {
    organizationId: string;
    fromMs: number;
    toMs: number;
    edgesMs: readonly number[];
  }): Promise<CreditSpendRow[]> {
    if (!this.peers.isSpendSourceAvailable()) {
      throw new Error("No spend ledger is composed, so credits cannot be allocated");
    }
    const acceptedAtMs = await this.peers.findPiiRedactionModelAcceptedAtMs({ organizationId });
    if (acceptedAtMs === null) return [];
    const from = Math.max(fromMs, acceptedAtMs);
    if (from >= toMs) return [];
    const sums = await this.peers.findSpendSumsByRequestType({
      tenantIds: await this.peers.listProjectIds({ organizationId }),
      requestType: PII_REDACTION_REQUEST_TYPE,
      fromMs: from,
      ...(Number.isFinite(toMs) ? { toMs } : {}),
      edgesMs,
    });
    return sums.map(({ stretch, firstOccurredAtMs, costNanoUsd }) => ({
      requestId: `stretch-${stretch}`,
      occurredAtMs: firstOccurredAtMs,
      costNanoUsd,
    }));
  }
}

/**
 * Every time allocation can change (a purchase starting, expiring, disputed, kept or refunded) and
 * the window's own edges: between two of them the usable purchases stay the same, so one sum
 * pays out exactly as its rows would one by one, and a window's share is whole stretches.
 */
function allocationEdgesMs({
  purchases,
  fromMs,
  toMs,
}: {
  purchases: readonly CreditAllocationPurchase[];
  fromMs: number;
  toMs: number;
}): number[] {
  const edges = purchases.flatMap((purchase) => [
    purchase.purchasedAtMs,
    purchase.expiresAtMs,
    purchase.disputedAtMs,
    purchase.keptAtMs,
    purchase.refundedAtMs,
  ]);
  return [...new Set([...edges, fromMs, toMs])]
    .filter((edge): edge is number => edge !== null && Number.isFinite(edge))
    .toSorted((a, b) => a - b);
}

function unallocated(purchases: readonly CreditAllocationPurchase[]): CreditLedger {
  return { ...allocateCredits({ purchases, rows: [] }), purchases, rows: [] };
}

function planLabelOf({
  usageBilled,
  free,
}: {
  usageBilled: boolean;
  free: boolean;
}): CreditPlanLabel {
  if (usageBilled) return "pay_as_you_go";
  return free ? "free" : "other";
}

function purchaseViewOf({
  record,
  remainingNanoUsd,
  status,
}: {
  record: CreditPurchaseRecord;
  remainingNanoUsd: number;
  status: CreditPurchaseView["status"];
}): CreditPurchaseView {
  return {
    id: record.id,
    amountUsd: record.amountUsdCents / 100,
    chargedAmountMinor: record.chargedAmountMinor,
    chargedCurrency: record.chargedCurrency,
    purchasedAt: record.purchasedAt.epochMilliseconds,
    expiresAt: record.expiresAt.epochMilliseconds,
    remainingUsd: usdOf(remainingNanoUsd),
    status,
  };
}
