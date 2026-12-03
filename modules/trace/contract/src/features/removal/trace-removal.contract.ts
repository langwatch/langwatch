import type {
  ErasureOrganizationInput,
  ErasureRequestDetail,
  ErasureRequestInput,
  ErasureRequestList,
  ErasureRetryResult,
  TraceArchiveResult,
  TraceErasureFiled,
  TraceErasureInput,
  TraceRemovalStateAnswer,
  TraceRemovalStateInput,
  TraceRestoreResult,
  TracesByUser,
  TracesByUserInput,
  TraceSelectionInput,
  UserErasureInput,
} from "./trace-removal.schemas.ts";

/** Who asks: the signed-in person the transport resolved. */
type Caller = { callerUserId: string };

/**
 * Archive, restore and GDPR erasure of traces (ADR-217). Project operations trust the route's
 * declared `traces:delete`; organization operations keep only the projects where the caller holds
 * it and refuse with `forbidden` when none is left.
 */
export type TraceRemovalApi = Readonly<{
  archiveTraces(input: TraceSelectionInput & Caller): Promise<TraceArchiveResult>;
  /** Refuses with `trace_deleted` when any named trace was deleted forever. */
  restoreTraces(input: TraceSelectionInput & Caller): Promise<TraceRestoreResult>;
  requestTraceErasure(input: TraceErasureInput & Caller): Promise<TraceErasureFiled>;
  listTracesByUser(input: TracesByUserInput & Caller): Promise<TracesByUser>;
  /** Refuses with `no_matching_traces` when no trace in the kept projects carries the user ID. */
  requestUserErasure(input: UserErasureInput & Caller): Promise<TraceErasureFiled>;
  /** Newest first; only requests touching a project where the caller holds `traces:delete`. */
  listErasureRequests(input: ErasureOrganizationInput & Caller): Promise<ErasureRequestList>;
  getErasureRequest(input: ErasureRequestInput & Caller): Promise<ErasureRequestDetail>;
  /** Marks a failed request's failed chunks again; a request that is not failed is left alone. */
  retryErasureRequest(input: ErasureRequestInput & Caller): Promise<ErasureRetryResult>;
  traceRemovalState(input: TraceRemovalStateInput): Promise<TraceRemovalStateAnswer>;
}>;
