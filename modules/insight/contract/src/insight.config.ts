/**
 * What the insight module reads from its environment: how long a daily run waits for Langy's
 * turn. Unset or unusable reads the default; past the cap reads the cap, inside the lease.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { Config, type ConfigOf } from "@langwatch/config";
import { z } from "zod";

import {
  INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS,
  INSIGHT_DAILY_RUN_TURN_WAIT_MS,
} from "./insight-daily-run.ts";

/** Milliseconds; a value that is not a positive number takes the default. */
const turnWaitMs = z
  .string()
  .optional()
  .transform((value) => {
    const override = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
    if (!Number.isFinite(override) || override <= 0) return INSIGHT_DAILY_RUN_TURN_WAIT_MS;
    return Math.min(override, INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS);
  });

export const insightConfig = Config.define((c) => ({
  /** How long a daily run waits for Langy's turn before it stops it and records `timeout`. */
  dailyRunTurnWaitMs: c.env("INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS", turnWaitMs),
}));

export type InsightServerConfig = ConfigOf<typeof insightConfig>;
