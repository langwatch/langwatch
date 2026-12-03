import type { Named } from "@langwatch/module";
import { z } from "zod";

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
