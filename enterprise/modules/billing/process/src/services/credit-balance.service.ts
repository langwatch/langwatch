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
  type AutoTopUpView,
  type CreditPayer,
  type CreditPayerRead,
  type CreditsSummary,
  type Currency,
  type CurrencyRequest,
  type ModelCallPayerRead,
  type PiiChargeability,
  parseGrowthSeatPlanType,
} from "@langwatch/enterprise-billing-contract";
import { LANGWATCH_MODELS_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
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
  allocateCreditsByStretch,
  type CreditAllocation,
  type CreditAllocationPurchase,
  creditAllocationEdgesMs,
  creditAllocationPurchaseOf,
  creditBalanceNanoUsdAt,
  creditPurchaseStatusAt,
  creditRowsReadStart,
  creditSpendInWindow,
  type CreditSpendRow,
  isCreditUsableAt,
} from "../rules/credit-allocation.rules.ts";
import { creditPayerOf } from "../rules/credit-payer.rules.ts";
import {
  creditPlanLabelOf,
  creditPurchaseViewOf,
  creditUsdOf,
} from "../rules/credit-summary.rules.ts";
import { billingMonthWindowMs } from "../rules/instant-eval-meter.rules.ts";
import { isLinePayableAt, type PriceLine } from "../rules/price-line.rules.ts";
import { usageBilledOf } from "../rules/usage-billed.rules.ts";
import type { CreditRelease } from "./credit-release.service.ts";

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

/** The spend types credits pay, each billed by its own meter for what credits did not pay. */
export type CreditPaidRequestType =
  | typeof PII_REDACTION_REQUEST_TYPE
  | typeof LANGWATCH_MODELS_REQUEST_TYPE;

/** The credit-paid part of a report window, or `no_credits` when no purchase could pay in it. */
export type CreditSpendInWindow =
  | { outcome: "no_credits" }
  | { outcome: "allocated"; billableNanoUsd: number; creditPaidNanoUsd: number };

/** One allocation over the rows a window needs, with the purchases it ran over. */
type CreditLedger = CreditAllocation &
  Readonly<{ purchases: readonly CreditAllocationPurchase[]; rows: readonly CreditSpendRow[] }>;

/** The auto top-up row where auto top-up is not composed: never offered, never on. */
const NO_AUTO_TOP_UP: AutoTopUpView = {
  offered: false,
  status: "never",
  amountUsd: null,
  charge: null,
  thresholdUsd: null,
  monthlyLimitUsd: null,
  chargedThisMonthUsd: 0,
  limitReached: false,
  limitResetsAt: null,
  card: null,
  endReason: null,
  endedAt: null,
  confirmUrl: null,
};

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
   * Whether PII model use can be charged now: usable credits where they are released, or a bill
   * that carries the PII price. Anything unread is never taken as there, or as missing.
   */
  async getPiiChargeability({
    organizationId,
    creditRelease,
  }: {
    organizationId: string;
    /** Credits pay Strict only where they are released. */
    creditRelease: CreditRelease;
  }): Promise<PiiChargeability> {
    try {
      const unreleased = creditRelease === "unknown" ? null : 0;
      const { balanceNanoUsd } =
        creditRelease === "released"
          ? await this.getBalance({ organizationId })
          : { balanceNanoUsd: unreleased };
      if (balanceNanoUsd !== null && balanceNanoUsd > 0) return "chargeable";
      if (await this.#billCarriesPii({ organizationId })) return "chargeable";
      return balanceNanoUsd === null ? "unknown" : "not_chargeable";
    } catch (error) {
      logger.error({ organizationId, error }, "could not read whether PII can be charged");
      return "unknown";
    }
  }

  async #billCarriesPii({ organizationId }: { organizationId: string }): Promise<boolean> {
    const verdict = usageBilledOf({
      lookup: await this.peers.getOrganizationForBilling(organizationId),
    });
    if (!verdict.usageBilled) return false;
    const atMs = this.now().epochMilliseconds;
    const { stripeCustomerId } = verdict.organization;
    return isLinePayableAt({
      line: await this.peers.findPiiPriceLine({ stripeCustomerId, atMs }),
      atMs,
    });
  }

  /**
   * Who pays for an API call to LangWatch models now (ADR-252 decision 2): credits, then the
   * monthly bill for any usage-billed organisation (no price line is asked), else nobody. A
   * failed purchases or balance read is `unknown`, never free. Throws only when the organisation
   * lookup fails.
   */
  async getModelCallPayer({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Omit<ModelCallPayerRead, "payer"> & { payer: CreditPayer }> {
    const records = await this.peers.findPurchases({ organizationId }).catch((error: unknown) => {
      logger.error({ organizationId, error }, "could not read the credit purchases");
      return null;
    });
    // Unread purchases never answer `none`, so `hasPurchased` is not asked of them.
    const hasPurchased = (records?.length ?? 0) > 0;
    const balanceNanoUsd =
      records === null
        ? null
        : await this.#balanceNanoUsd({ organizationId, records }).catch((error: unknown) => {
            logger.error({ organizationId, error }, "could not read the credit balance");
            return null;
          });
    if (balanceNanoUsd !== null && balanceNanoUsd > 0) {
      return { payer: "credits", balanceNanoUsd, hasPurchased };
    }
    const { usageBilled } = usageBilledOf({
      lookup: await this.peers.getOrganizationForBilling(organizationId),
    });
    return { payer: creditPayerOf({ balanceNanoUsd, usageBilled }), balanceNanoUsd, hasPurchased };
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
    requestType,
  }: {
    organizationId: string;
    fromMs: number;
    toMs: number;
    /** The meter asking: only its own rows are summed (ADR-252 decision 6). */
    requestType: CreditPaidRequestType;
  }): Promise<CreditSpendInWindow> {
    const records = await this.peers.findPurchases({ organizationId });
    const ledger = await this.#ledger({ organizationId, records, fromMs, toMs });
    if (ledger === "no_credits") return { outcome: "no_credits" };
    return {
      outcome: "allocated",
      ...creditSpendInWindow({ ...ledger, fromMs, toMs, requestType }),
    };
  }

  /**
   * The Credits box. `available` is the caller's answer (release flag and Cloud), read through
   * billing's flag binding. Purchases are listed newest first.
   */
  async summary({
    organizationId,
    available,
    request,
    autoTopUp = NO_AUTO_TOP_UP,
  }: {
    organizationId: string;
    available: boolean;
    request?: CurrencyRequest;
    /** The auto top-up row (ADR-253); absent where it is not composed. */
    autoTopUp?: AutoTopUpView;
  }): Promise<CreditsSummary> {
    const now = this.now();
    const nowMs = now.epochMilliseconds;
    const month = billingMonthWindowMs(billingMonthOf({ now }));
    const records = await this.peers.findPurchases({ organizationId });
    // What an expired purchase left unused needs its rows from its start, before this month too.
    const expiredStartsMs = records
      .filter(({ expiresAt }) => expiresAt.epochMilliseconds <= nowMs)
      .map(({ purchasedAt }) => purchasedAt.epochMilliseconds);
    const [ledger, plan, { usageBilled, monthlyBillPays }] = await Promise.all([
      this.#ledger({
        organizationId,
        records,
        fromMs: Math.min(month.fromMs, nowMs, ...expiredStartsMs),
        splitsMs: [month.fromMs],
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
    const balanceUsd = creditUsdOf(balanceNanoUsd);

    return {
      available,
      balanceUsd,
      runningLow: balanceNanoUsd > 0 && balanceUsd <= CREDIT_RUNNING_LOW_USD,
      payer: creditPayerOf({ balanceNanoUsd, usageBilled: monthlyBillPays }),
      planLabel: creditPlanLabelOf({ usageBilled, free: plan.free }),
      currency: parseGrowthSeatPlanType(plan.type)?.currency ?? this.peers.detectCurrency(request),
      spentFromCreditsThisMonthUsd: creditUsdOf(
        creditSpendInWindow({ ...allocated, fromMs: month.fromMs, toMs: Infinity })
          .creditPaidNanoUsd,
      ),
      expiringIn30DaysUsd: creditUsdOf(
        allocated.purchases
          .filter(({ expiresAtMs }) => expiresAtMs <= nowMs + EXPIRING_SOON_MS)
          .reduce((sum, purchase) => sum + leftOf(purchase), 0),
      ),
      purchases: records.toReversed().map((record) => {
        const purchase = creditAllocationPurchaseOf(record);
        const remainingNanoUsd = allocated.remainingNanoUsdByPurchase.get(purchase.id) ?? 0;
        const status = creditPurchaseStatusAt({ purchase, remainingNanoUsd, atMs: nowMs });
        // An expired purchase names what it left unused; every other row what it can still pay.
        return creditPurchaseViewOf({
          record,
          remainingNanoUsd: status === "expired" ? remainingNanoUsd : leftOf(purchase),
          status,
        });
      }),
      autoTopUp,
    };
  }

  /** The balance now in nano-USD, as routing reads it; null when it could not be read. */
  async getBalance({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ balanceNanoUsd: number | null }> {
    const balanceNanoUsd = await this.#balanceNanoUsd({ organizationId }).catch(
      (error: unknown) => {
        logger.error({ organizationId, error }, "could not read the credit balance");
        return null;
      },
    );
    return { balanceNanoUsd };
  }

  /** The balance now; zero without a purchase that is still alive, reading no row then. */
  async #balanceNanoUsd({
    organizationId,
    records: read,
  }: {
    organizationId: string;
    records?: readonly CreditPurchaseRecord[];
  }): Promise<number> {
    const nowMs = this.now().epochMilliseconds;
    const records = read ?? (await this.peers.findPurchases({ organizationId }));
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
    splitsMs = [],
  }: {
    organizationId: string;
    records: readonly CreditPurchaseRecord[];
    fromMs: number;
    toMs: number;
    /** More times a stretch must not cross, so a window inside the read sums apart. */
    splitsMs?: readonly number[];
  }): Promise<CreditLedger | "no_credits"> {
    const purchases = records
      .map(creditAllocationPurchaseOf)
      .filter(({ purchasedAtMs }) => purchasedAtMs < toMs);
    const start = creditRowsReadStart({ purchases, fromMs, toMs });
    if (start.outcome === "none") return "no_credits";
    // The window's own rows are read too: its billable total counts spend from before a purchase.
    const readFromMs = Math.min(start.fromMs, fromMs);
    const rows = await this.#billableRows({
      organizationId,
      fromMs: readFromMs,
      toMs,
      edgesMs: creditAllocationEdgesMs({
        purchases,
        fromMs,
        toMs,
        splitsMs,
      }),
    });
    return { ...allocateCreditsByStretch({ purchases, rows }), purchases, rows };
  }

  /**
   * The one billable-spend read (ADR-250 decision 3, ADR-252 decision 1): priced, confirmed
   * `pii_redaction` spend from the later of `fromMs` and the acceptance (none without one), and
   * `langwatch_models` spend from `fromMs`, each one sum per stretch between `edgesMs` and UTC day.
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
    const tenantIds = await this.peers.listProjectIds({ organizationId });
    const read = async ({ requestType, from }: { requestType: string; from: number }) => {
      if (from >= toMs) return [];
      const sums = await this.peers.findSpendSumsByRequestType({
        tenantIds,
        requestType,
        fromMs: from,
        ...(Number.isFinite(toMs) ? { toMs } : {}),
        edgesMs,
      });
      const prefix = requestType === PII_REDACTION_REQUEST_TYPE ? "" : "models-";
      return sums.map(({ stretch, firstOccurredAtMs, costNanoUsd }) => ({
        requestId: `${prefix}stretch-${stretch}@${firstOccurredAtMs}`,
        occurredAtMs: firstOccurredAtMs,
        costNanoUsd,
        requestType,
      }));
    };
    const [strict, modelCalls] = await Promise.all([
      acceptedAtMs === null
        ? []
        : read({ requestType: PII_REDACTION_REQUEST_TYPE, from: Math.max(fromMs, acceptedAtMs) }),
      read({ requestType: LANGWATCH_MODELS_REQUEST_TYPE, from: fromMs }),
    ]);
    return [...strict, ...modelCalls];
  }
}

function unallocated(purchases: readonly CreditAllocationPurchase[]): CreditLedger {
  return { ...allocateCredits({ purchases, rows: [] }), purchases, rows: [] };
}
