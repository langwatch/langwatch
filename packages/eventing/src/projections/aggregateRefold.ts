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

/** When the first and the last event the log holds of one aggregate occurred. */
export interface AggregateSpan {
  readonly firstAtMs: number;
  readonly lastAtMs: number;
}

/**
 * One aggregate a fold rebuilds because a command brought old events into it (ADR-289). It
 * carries every event it brought and the aggregate's span, so the rebuild asks the log neither.
 */
export const historyRebuildJobSchema = z.object({
  ...aggregateRefoldJobSchema.shape,
  firstAtMs: z.number(),
  lastAtMs: z.number(),
  events: z.array(z.unknown()).min(1),
});

export type HistoryRebuildJob<EventType> = Omit<
  z.infer<typeof historyRebuildJobSchema>,
  "events"
> & { events: EventType[] };
