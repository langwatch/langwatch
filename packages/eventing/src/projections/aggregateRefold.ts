import { z } from "zod";

/**
 * One aggregate a fold lane refolds from its log after an erasure (ADR-217 §12). It is queued in
 * the aggregate's own group on the lane, so no live fold job of that aggregate can race it.
 */
export const aggregateRefoldJobSchema = z.object({
  tenantId: z.string().min(1),
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1),
  /** The erasure that asked; absent on a job an earlier release queued. */
  erasureId: z.string().min(1).optional(),
  /** What was erased from the aggregate, left out where the history read still holds it. */
  erased: z
    .array(
      z.object({
        traceIdPath: z.array(z.string()).readonly().optional(),
        traceIds: z.array(z.string()).readonly().optional(),
        eventIds: z.array(z.string()).readonly().optional(),
      }),
    )
    .readonly()
    .optional(),
});

export type AggregateRefoldJob = z.infer<typeof aggregateRefoldJobSchema>;

/** A refold with the erasure its deletes are sent once for. */
export type AggregateRefold = AggregateRefoldJob & { erasureId: string };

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
