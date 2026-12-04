import type { Named } from "@langwatch/module";
import { z } from "zod";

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

/** The projects asked about: one organization's, as a read over a tenant set requires. */
const removedTraceHoldersInputSchemaDefinition = z.object({
  projectIds: z.array(z.string().min(1)).min(1),
});
export interface RemovedTraceHoldersInputSchema extends Named<
  typeof removedTraceHoldersInputSchemaDefinition
> {}
export const removedTraceHoldersInputSchema: RemovedTraceHoldersInputSchema =
  removedTraceHoldersInputSchemaDefinition;
export type RemovedTraceHoldersInput = z.infer<typeof removedTraceHoldersInputSchema>;

/** The traces asked about, of one project. */
const erasedTraceIdsInputSchemaDefinition = z.object({
  projectId: z.string().min(1),
  traceIds: z.array(z.string().min(1)),
});
export interface ErasedTraceIdsInputSchema extends Named<
  typeof erasedTraceIdsInputSchemaDefinition
> {}
export const erasedTraceIdsInputSchema: ErasedTraceIdsInputSchema =
  erasedTraceIdsInputSchemaDefinition;
export type ErasedTraceIdsInput = z.infer<typeof erasedTraceIdsInputSchema>;

/**
 * How long an owner waits before it erases a marked chunk: twice the time a process may still
 * believe a project has no erasure, so what it stored meanwhile is erased too (ADR-217 §9).
 */
export const TRACE_ERASURE_OWNER_DELAY_MS = 60_000;

/**
 * What another module may ask about removed traces (ADR-217 §4). Analytics asks which projects
 * hold an archived or deleted trace and answers those from the per-trace tables, except cost and
 * token sums, which read the rollup.
 */
export type TraceRemovalReadsApi = Readonly<{
  findProjectsHoldingRemovedTraces(input: RemovedTraceHoldersInput): Promise<string[]>;
  /**
   * The asked traces deleted forever, for a writer about to store something of them. Cheap for a
   * project that erased nothing, and a failed lookup answers none, so it never stops a write.
   */
  findErasedTraceIds(input: ErasedTraceIdsInput): Promise<string[]>;
}>;
