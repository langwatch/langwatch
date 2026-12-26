/**
 * What one Instant Eval's spend looks like on the gateway spend spine: a
 * confirmed outcome with no admission in front of it, priced here once, the
 * customer price on the record and our own cost beside it in the metadata.
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

import {
  INSTANT_EVAL_REQUEST_TYPE,
  INSTANT_EVAL_PRICING,
  INSTANT_EVAL_SPEND_MODEL,
  instantEvalRateVersion,
  type InstantEvalPricing,
} from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

/** USD to integer nano-USD, the spine's own unit, rounded once. */
export const NANO_USD_PER_USD = 1_000_000_000;

/** The prefix a run's request id carries, so the id is the run's own. */
const RUN_REQUEST_ID_PREFIX = "instanteval_";

/**
 * The app's KSUID resource for a judged query (`INSTANT_EVAL_QUERY`). The
 * literal rather than a constant table, for the same reason the run writer
 * carries its own: the prefix is on every id a customer has seen.
 */
const INSTANT_EVAL_QUERY_KSUID_RESOURCE = "instantevalquery";

/** What one query or one run spent on judgements. */
export interface InstantEvalSpendRecord {
  readonly projectId: string;
  /**
   * The run this spend belongs to, when it belongs to one. A synchronous
   * query has no durable resource to point at; naming a run is what makes
   * "what did that run cost" a query rather than a guess from timestamps.
   */
  readonly runId?: string;
  /** A hosted caller's id for this spend, the same on a retry. */
  readonly batchId?: string;
  /** The key a hosted call's spend is billed to; absent for a project's own judgements. */
  readonly virtualKeyId?: string;
  /** Input tokens the classifier billed for. */
  readonly inputTokens: number;
  /** Classifications made, which is one per judged text. */
  readonly requests: number;
  /** What the classifier charged us, in USD. */
  readonly costUsd: number;
  /** What the customer is charged, in USD: the cost at the published markup. */
  readonly priceUsd: number;
  readonly occurredAt: Instant;
}

/** Who a project's spend is billed against. */
export interface InstantEvalSpendAttribution {
  readonly organizationId: string;
  readonly teamId: string;
}

/**
 * A run's id is derived from the run, and a hosted batch's from its caller's id, so one delivered
 * twice is one request. A query mints a fresh one, so a retry is a second query. A routed page
 * billed after its run finished has its own id beside the run's (ADR-190 decision 3).
 */
export function instantEvalSpendRequestId({
  runId,
  batchId,
  latePage,
  besideId,
}: {
  runId?: string;
  batchId?: string;
  latePage?: number;
  /** Spend its run or query never counts, under an id minted once, so a retry is one row. */
  besideId?: string;
}): string {
  if (!runId) {
    if (besideId) return besideId;
    return batchId
      ? `${INSTANT_EVAL_QUERY_KSUID_RESOURCE}_${batchId}`
      : generate(INSTANT_EVAL_QUERY_KSUID_RESOURCE).toString();
  }
  const runRequestId = `${RUN_REQUEST_ID_PREFIX}${runId}`;
  if (besideId) return `${runRequestId}_beside_${besideId}`;
  return latePage === undefined ? runRequestId : `${runRequestId}_late_page_${latePage}`;
}

/** An id for one spend beside a run or a query, minted before it is first recorded. */
export function instantEvalBesideSpendId(): string {
  return generate(INSTANT_EVAL_QUERY_KSUID_RESOURCE).toString();
}

/** The hold a synchronous query takes on the free budget while it judges; one per query. */
export function instantEvalQueryReservationId(): string {
  return `query:${generate(INSTANT_EVAL_QUERY_KSUID_RESOURCE).toString()}`;
}

export function usdToNanoUsd(usd: number): number {
  return Math.round(usd * NANO_USD_PER_USD);
}

/**
 * The metadata JSON the row carries beside the price, so the margin is
 * recoverable from the row without recomputing a rate that will change.
 */
export function instantEvalSpendMetadata(
  record: Pick<InstantEvalSpendRecord, "costUsd" | "requests" | "runId">,
): string {
  return JSON.stringify({
    instant_eval: {
      cost_usd: record.costUsd,
      requests: record.requests,
      ...(record.runId ? { run_id: record.runId } : {}),
    },
  });
}

/** The priced outcome one query or run appends to the spend spine. */
export interface InstantEvalPricedSpend {
  readonly requestId: string;
  readonly projectId: string;
  readonly organizationId: string;
  readonly teamId: string;
  readonly virtualKeyId?: string;
  readonly requestType: string;
  readonly model: string;
  readonly rateVersion: string;
  readonly inputTokens: number;
  readonly costNanoUsd: number;
  readonly metadata: string;
  /** Epoch milliseconds. */
  readonly occurredAt: number;
}

export function instantEvalPricedSpend({
  record,
  attribution,
  requestId,
  pricing = INSTANT_EVAL_PRICING,
}: {
  record: InstantEvalSpendRecord;
  attribution: InstantEvalSpendAttribution;
  requestId: string;
  pricing?: InstantEvalPricing;
}): InstantEvalPricedSpend {
  return {
    requestId,
    projectId: record.projectId,
    organizationId: attribution.organizationId,
    teamId: attribution.teamId,
    ...(record.virtualKeyId ? { virtualKeyId: record.virtualKeyId } : {}),
    requestType: INSTANT_EVAL_REQUEST_TYPE,
    model: INSTANT_EVAL_SPEND_MODEL,
    rateVersion: instantEvalRateVersion(pricing),
    inputTokens: record.inputTokens,
    // The CUSTOMER price, because that is the figure every consumer of the
    // ledger charges, caps and reports.
    costNanoUsd: usdToNanoUsd(record.priceUsd),
    metadata: instantEvalSpendMetadata(record),
    occurredAt: record.occurredAt.epochMilliseconds,
  };
}
