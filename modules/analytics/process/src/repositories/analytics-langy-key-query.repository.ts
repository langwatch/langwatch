import { z } from "zod";

/** One query a Langy session key ran: begun, or ended one way or the other, with its times. */
export const langyKeyQueryEntrySchema = z.union([
  z.object({ state: z.literal("started"), startedAt: z.number() }).strict(),
  z
    .object({ state: z.enum(["ok", "failed"]), startedAt: z.number(), endedAt: z.number() })
    .strict(),
]);
export type LangyKeyQueryEntry = z.infer<typeof langyKeyQueryEntrySchema>;
export type LangyKeyQueryEnd = Extract<LangyKeyQueryEntry, { endedAt: number }>;

/**
 * Each query a Langy session key ran, by the key's id, kept for a day. A start never replaces
 * an end, so a start that arrives late leaves the outcome standing.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
export abstract class AnalyticsLangyKeyQueryRepository {
  abstract recordStart(input: {
    apiKeyId: string;
    queryId: string;
    startedAt: number;
  }): Promise<void>;

  abstract recordEnd(input: {
    apiKeyId: string;
    queryId: string;
    entry: LangyKeyQueryEnd;
  }): Promise<void>;

  /** Every recorded query, per key id; a key with none answers an empty list. */
  abstract entriesOf(input: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryEntry[]>>;
}
