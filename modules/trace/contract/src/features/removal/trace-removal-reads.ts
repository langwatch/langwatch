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

/**
 * What another module may ask about removed traces (ADR-217 §4). Analytics asks which projects
 * hold an archived or deleted trace and answers those from the per-trace tables, except cost and
 * token sums, which read the rollup.
 */
export type TraceRemovalReadsApi = Readonly<{
  findProjectsHoldingRemovedTraces(input: RemovedTraceHoldersInput): Promise<string[]>;
}>;
