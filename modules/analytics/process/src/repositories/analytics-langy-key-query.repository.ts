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

/** The most queries kept per key, so a key that loops cannot grow its record without end. */
export const LANGY_KEY_QUERY_CAP = 500;

/** One key's recorded queries; capped once a query was left out, so the list is not complete. */
export type LangyKeyQueryRecord = Readonly<{ entries: LangyKeyQueryEntry[]; isCapped: boolean }>;

/**
 * Each query a Langy session key ran, by the key's id, kept for a day, up to the cap. A start
 * never replaces an end, so a start that arrives late leaves the outcome standing.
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

  /** The record of each key id; a key with none answers an empty, uncapped one. */
  abstract entriesOf(input: {
    apiKeyIds: readonly string[];
  }): Promise<Map<string, LangyKeyQueryRecord>>;
}
