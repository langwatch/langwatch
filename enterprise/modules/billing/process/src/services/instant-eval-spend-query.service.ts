/**
 * The organization's Instant Eval spend for a billing month, in meter units: in-platform judgements
 * plus API calls to LangWatch models minus what prepaid credits paid (ADR-252 decision 6). Read
 * across every project it owns, because the ledger's tenant is the project the call ran in.
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

import {
  INSTANT_EVAL_REQUEST_TYPE,
  LANGWATCH_MODELS_REQUEST_TYPE,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

import type { BillableEventsTotalResult } from "../rules/billing-month.rules.ts";
import {
  instantEvalWindowMs,
  nanoUsdToInstantEvalMeterUnits,
} from "../rules/instant-eval-meter.rules.ts";
import type { CreditPaidRequestType, CreditSpendInWindow } from "./credit-balance.service.ts";

const logger = createLogger("langwatch:billing:instantEvalSpendQuery");

/** The peers the read goes through, each one operation wide. */
interface InstantEvalSpendQueryPeers {
  /** Whether this deployment has the ledger a judgement's cost is read from. */
  isSpendSourceAvailable(): boolean;
  /** Every project of the organization, archived ones included. */
  listProjectIds(input: { organizationId: string }): Promise<readonly string[]>;
  /** The ledger read, in integer nano-USD, bounded to the month. */
  sumSpendNanoUsdByRequestType(input: {
    tenantIds: readonly string[];
    requestType: string;
    fromMs?: number;
    toMs?: number;
  }): Promise<number>;
  /** The window's billable model calls and the part prepaid credits paid, or `no_credits`. */
  findCreditSpendInWindow(input: {
    organizationId: string;
    fromMs: number;
    toMs: number;
    requestType: CreditPaidRequestType;
  }): Promise<CreditSpendInWindow>;
}

export class InstantEvalSpendQueryService {
  private constructor(private readonly peers: InstantEvalSpendQueryPeers) {}

  static create(peers: InstantEvalSpendQueryPeers): InstantEvalSpendQueryService {
    return new InstantEvalSpendQueryService(peers);
  }

  /**
   * `unavailable` where there is no ledger, which the caller treats as "not
   * now" rather than as a verified zero it would checkpoint against.
   * The month starts no earlier than `usageBilledSinceMs` (ADR-174 decision 23, proposed in v22).
   */
  async queryInstantEvalSpendTotal({
    organizationId,
    billingMonth,
    usageBilledSinceMs,
  }: {
    organizationId: string;
    billingMonth: string;
    usageBilledSinceMs: number | null;
  }): Promise<BillableEventsTotalResult> {
    if (!this.peers.isSpendSourceAvailable()) {
      logger.warn({ organizationId }, "no spend ledger, skipping the Instant Eval spend query");

      return { outcome: "unavailable" };
    }

    const window = instantEvalWindowMs({ billingMonth, usageBilledSinceMs });
    const tenantIds = await this.peers.listProjectIds({ organizationId });
    const [inPlatformNanoUsd, modelCallsNanoUsd] = await Promise.all([
      this.peers.sumSpendNanoUsdByRequestType({
        tenantIds,
        requestType: INSTANT_EVAL_REQUEST_TYPE,
        ...window,
      }),
      this.#unpaidModelCallsNanoUsd({ organizationId, tenantIds, window }),
    ]);

    return {
      outcome: "counted",
      total: nanoUsdToInstantEvalMeterUnits(inPlatformNanoUsd + modelCallsNanoUsd),
    };
  }

  /** Model calls in the window minus what credits paid; with no purchase that could pay, all. */
  async #unpaidModelCallsNanoUsd({
    organizationId,
    tenantIds,
    window,
  }: {
    organizationId: string;
    tenantIds: readonly string[];
    window: { fromMs: number; toMs: number };
  }): Promise<number> {
    if (window.fromMs >= window.toMs) return 0;
    const credited = await this.peers.findCreditSpendInWindow({
      organizationId,
      requestType: LANGWATCH_MODELS_REQUEST_TYPE,
      ...window,
    });
    if (credited.outcome === "allocated") {
      return credited.billableNanoUsd - credited.creditPaidNanoUsd;
    }
    return this.peers.sumSpendNanoUsdByRequestType({
      tenantIds,
      requestType: LANGWATCH_MODELS_REQUEST_TYPE,
      ...window,
    });
  }
}
