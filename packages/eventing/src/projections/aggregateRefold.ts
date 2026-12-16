import { z } from "zod";

/**
 * One aggregate a fold lane refolds from its log after an erasure (ADR-217 §12). It is queued in
 * the aggregate's own group on the lane, so no live fold job of that aggregate can race it.
 */
export const aggregateRefoldJobSchema = z.object({
  tenantId: z.string().min(1),
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1),
});

export type AggregateRefoldJob = z.infer<typeof aggregateRefoldJobSchema>;
