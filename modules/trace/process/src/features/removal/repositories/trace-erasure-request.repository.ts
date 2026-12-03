import type { StoredProjection, StoredProjectionRead } from "@langwatch/eventing";

import type { TraceErasureRequestState } from "../rules/trace-erasure-request.rules.ts";

/** One folded request, with the id of the last event it applied (the row's version). */
export type TraceErasureRequestRecord = TraceErasureRequestState & { lastAppliedEventId: string };

/** What a service reads of the requests; only the projection writes them. */
export interface TraceErasureRequestReader {
  /** Newest first. */
  listByOrganization(params: {
    organizationId: string;
    limit: number;
  }): Promise<TraceErasureRequestRecord[]>;

  findById(params: {
    organizationId: string;
    requestId: string;
  }): Promise<TraceErasureRequestRecord | null>;
}

/** The `trace_erasure` aggregate's Postgres projection rows (`TraceErasureRequest`). */
export abstract class TraceErasureRequestRepository implements TraceErasureRequestReader {
  abstract getProjection(params: {
    requestId: string;
  }): Promise<StoredProjectionRead<TraceErasureRequestState>>;

  abstract storeProjection(params: {
    projection: StoredProjection<TraceErasureRequestState>;
  }): Promise<void>;

  abstract listByOrganization(params: {
    organizationId: string;
    limit: number;
  }): Promise<TraceErasureRequestRecord[]>;

  abstract findById(params: {
    organizationId: string;
    requestId: string;
  }): Promise<TraceErasureRequestRecord | null>;
}
