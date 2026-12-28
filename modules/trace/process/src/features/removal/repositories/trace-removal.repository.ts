import type { TraceRemovalRow } from "../rules/trace-removal.rules.ts";

/** How many traces of one project carry a user ID, and when the first and last arrived. */
export type TraceUserCount = {
  tenantId: string;
  count: number;
  firstOccurredAt: number | null;
  lastOccurredAt: number | null;
};

/**
 * Trace's removal markers (`trace_removals`) and the summary reads removal needs: when each trace
 * started, and which traces carry a user ID (`Attributes['langwatch.user_id']`).
 */
export abstract class TraceRemovalRepository {
  /** Writes the rows of one tenant; a row's version is its `updatedAt`. */
  abstract insertRows(params: {
    tenantId: string;
    rows: readonly TraceRemovalRow[];
  }): Promise<void>;

  /** Every stored row of these traces, any version. */
  abstract findRows(params: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<TraceRemovalRow[]>;

  /** Whether any trace of this tenant was erased (a 'deleted' row is final). */
  abstract hasErasedTraces(params: { tenantId: string }): Promise<boolean>;

  /** Of these traces, the ones erased by a GDPR request; `markedBy` leaves out later marks. */
  abstract findErasedTraceIds(params: {
    tenantId: string;
    traceIds: readonly string[];
    /** Epoch ms the 'deleted' row was written at the latest. */
    markedBy?: number;
  }): Promise<Set<string>>;

  /** One page of a project's erased traces, in id order, each with its latest request. */
  abstract findErasedPage(params: {
    tenantId: string;
    afterTraceId: string;
    limit: number;
  }): Promise<{ traceId: string; requestId: string }[]>;

  /** Each known trace's own start, epoch ms; an unknown trace is absent. */
  abstract findOccurredAt(params: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>>;

  /** The earlier of each known trace's own start and its arrival here, epoch ms. */
  abstract findFirstSeen(params: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>>;

  /** Per project of one organization, the traces whose user ID is exactly `userId`. */
  abstract countByUserId(params: {
    tenantIds: readonly string[];
    userId: string;
  }): Promise<TraceUserCount[]>;

  /** The project's stored traces, anyone's, that started between two times (epoch ms). */
  abstract countTracesBetween(params: {
    tenantId: string;
    fromOccurredAt: number;
    toOccurredAt: number;
  }): Promise<number>;

  /** The project's traces any of these erasure requests marked. */
  abstract countMarkedBy(params: {
    tenantId: string;
    requestIds: readonly string[];
  }): Promise<number>;

  /**
   * One page of a project's trace ids carrying `userId`, in id order after `afterTraceId`,
   * leaving out those `requestId` already marked: a Retry from the start counts each once.
   */
  abstract findTraceIdsByUserId(params: {
    tenantId: string;
    userId: string;
    afterTraceId: string;
    limit: number;
    requestId: string;
  }): Promise<string[]>;
}
