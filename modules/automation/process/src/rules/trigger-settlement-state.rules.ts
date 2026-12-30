import { triggerActionClassSchema } from "@langwatch/automation-contract";
import { z } from "zod";

const pendingMatchSchema = z.object({
  settleDueAt: z.number(),
  dispatchDueAt: z.number(),
  actionClass: triggerActionClassSchema,
  settleWindowBucket: z.string(),
  /** The micro-batch matched it in ClickHouse: dispatch skips the in-memory confirm. */
  confirmedBy: z.literal("microbatch").optional(),
  /** Digest of the query the match was checked against. */
  checkedQuery: z.string().optional(),
});
type PendingMatch = z.infer<typeof pendingMatchSchema>;

export const triggerSettlementStateSchema = z.object({
  pendingMatches: z.record(z.string(), pendingMatchSchema),
  overflowFlushed: z.number(),
});
type TriggerSettlementState = z.infer<typeof triggerSettlementStateSchema>;

export const MAX_PENDING_MATCHES = 1_000;
/**
 * Traces per persist-match outbox message, sized to stay inside the
 * outbox lease even degraded: 25 traces through a 4-wide pool at ~4s
 * each is ~25-30s against a 300s lease.
 */
export const PERSIST_PAGE_MAX = 25;
export type SettlementState = TriggerSettlementState;

export const INITIAL_SETTLEMENT_STATE: SettlementState = {
  pendingMatches: {},
  overflowFlushed: 0,
};

/** A match evicted from the pending set by the cap — flushed to immediate
 *  dispatch instead of being discarded. */
export interface OverflowFlush {
  traceId: string;
  match: PendingMatch;
}

/** One persist-match outbox message: a bounded page of settled traces. */
export interface PersistPage {
  traceIds: string[];
  /**
   * Deterministic message-key body. The settle window bucket is INSIDE
   * the hash on purpose: keyed on traceIds alone, a later round over the
   * same traces would collide with the completed page and be swallowed.
   */
  pageKey: string;
  /** Traces of the page the micro-batch matched; absent when none. Outside the page key. */
  confirmedTraceIds?: string[];
  /** Digest of the query each trace was checked against, by trace; outside the page key. */
  checkedQueries?: Record<string, string>;
}
