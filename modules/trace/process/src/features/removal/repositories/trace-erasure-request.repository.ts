import type { StoredProjection, StoredProjectionRead } from "@langwatch/eventing";

import type { TraceErasureRequestState } from "../rules/trace-erasure-request.rules.ts";

/** One folded request, with the id of the last event it applied (the row's version). */
export type TraceErasureRequestRecord = TraceErasureRequestState & { lastAppliedEventId: string };

/** A request every owner finished, as a repeat of it needs it. */
export type FinishedTraceErasure = Pick<
  TraceErasureRequestState,
  "requestId" | "organizationId" | "requestedByUserId" | "reference" | "source" | "projectIds"
>;

/** What a service reads of the requests; only the projection writes them. */
export interface TraceErasureRequestReader {
  /** Newest first. */
  findByOrganization(params: {
    organizationId: string;
    limit: number;
  }): Promise<TraceErasureRequestRecord[]>;

  findById(params: {
    organizationId: string;
    requestId: string;
  }): Promise<TraceErasureRequestRecord | null>;

  /** Every request of the organization that is done. */
  findFinished(params: { organizationId: string }): Promise<FinishedTraceErasure[]>;

  /** Every request of the organization that reads failed, oldest first. */
  findFailed(params: { organizationId: string }): Promise<TraceErasureRequestRecord[]>;
}

/** The `trace_erasure` aggregate's Postgres projection rows (`TraceErasureRequest`). */
export abstract class TraceErasureRequestRepository implements TraceErasureRequestReader {
  abstract getProjection(params: {
    requestId: string;
  }): Promise<StoredProjectionRead<TraceErasureRequestState>>;

  abstract storeProjection(params: {
    projection: StoredProjection<TraceErasureRequestState>;
  }): Promise<void>;

  abstract findByOrganization(params: {
    organizationId: string;
    limit: number;
  }): Promise<TraceErasureRequestRecord[]>;

  abstract findById(params: {
    organizationId: string;
    requestId: string;
  }): Promise<TraceErasureRequestRecord | null>;

  abstract findFinished(params: { organizationId: string }): Promise<FinishedTraceErasure[]>;

  abstract findFailed(params: { organizationId: string }): Promise<TraceErasureRequestRecord[]>;
}
