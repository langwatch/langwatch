import type { Named } from "@langwatch/module";
import { z } from "zod";

/** ADR-264: investigations per evaluation per UTC day. */
export const ASK_LANGY_MAX_PER_DAY_DEFAULT = 3;
export const ASK_LANGY_MAX_PER_DAY_MIN = 1;
export const ASK_LANGY_MAX_PER_DAY_MAX = 20;
/** ADR-264: findings in a row with no reaction before the action pauses itself. */
export const ASK_LANGY_STOP_AFTER_IGNORED_DEFAULT = 10;
export const ASK_LANGY_STOP_AFTER_IGNORED_MIN = 1;
export const ASK_LANGY_STOP_AFTER_IGNORED_MAX = 50;
/** Investigations per project per UTC day, across its evaluations. */
export const ASK_LANGY_PROJECT_MAX_PER_DAY = 20;
/** Trace ids one investigation hands Langy; the rest are counted. */
export const ASK_LANGY_MAX_TRACE_IDS = 50;
/** The fixed charge one investigation holds on the evaluation's daily cap, in USD. */
export const ASK_LANGY_INVESTIGATION_CHARGE_USD = 0.5;
/** The cadence a newly ticked action batches by. */
export const ASK_LANGY_DEFAULT_CADENCE = "15min_digest" as const;

const askLangyActionParamsSchemaDefinition = z.object({
  /** The person whose Agent Feed the findings land in; the server sets it on save. */
  ownerUserId: z.string().min(1).optional(),
  maxPerDay: z
    .number()
    .int()
    .min(
      ASK_LANGY_MAX_PER_DAY_MIN,
      `Investigations per day are at least ${ASK_LANGY_MAX_PER_DAY_MIN}.`,
    )
    .max(
      ASK_LANGY_MAX_PER_DAY_MAX,
      `Investigations per day are at most ${ASK_LANGY_MAX_PER_DAY_MAX}.`,
    )
    .default(ASK_LANGY_MAX_PER_DAY_DEFAULT),
  stopAfterIgnored: z
    .number()
    .int()
    .min(
      ASK_LANGY_STOP_AFTER_IGNORED_MIN,
      `Pause after at least ${ASK_LANGY_STOP_AFTER_IGNORED_MIN} finding with no reaction.`,
    )
    .max(
      ASK_LANGY_STOP_AFTER_IGNORED_MAX,
      `Pause after at most ${ASK_LANGY_STOP_AFTER_IGNORED_MAX} findings with no reaction.`,
    )
    .default(ASK_LANGY_STOP_AFTER_IGNORED_DEFAULT),
  /** Epoch ms: only findings filed after it count toward the stopper. Set on create and resume. */
  findingsCountFrom: z.number().int().nonnegative().optional(),
});
export interface AskLangyActionParamsSchema extends Named<
  typeof askLangyActionParamsSchemaDefinition
> {}
export const askLangyActionParamsSchema: AskLangyActionParamsSchema =
  askLangyActionParamsSchemaDefinition;
export type AskLangyActionParams = z.infer<typeof askLangyActionParamsSchema>;
