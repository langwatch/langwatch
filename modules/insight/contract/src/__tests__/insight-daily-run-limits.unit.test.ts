/**
 * How long a daily run may take, and the order its limits must keep: the run's wait for Langy
 * ends inside its outbox lease, and Langy's own turn ceiling outlasts both.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import {
  INSIGHT_DAILY_RUN_EXPIRY_MS,
  INSIGHT_DAILY_RUN_HELD_KEY_MIN_REMAINING_MS,
  INSIGHT_DAILY_RUN_LEASE_MS,
  INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS,
  INSIGHT_DAILY_RUN_TURN_WAIT_MS,
} from "../insight-daily-run.ts";
import { insightConfig } from "../insight.config.ts";

const MINUTE = 60_000;

/** Mirrors `defaultMaxTurnDuration` in services/langyagent/transport/rpc/handlers.go. */
const LANGY_TURN_CEILING_MS = 45 * MINUTE;

const turnWaitFrom = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({ owners: [{ name: "insight", config: insightConfig }], environment }).insight
    .dailyRunTurnWaitMs;

describe("given the daily run's limits", () => {
  /** @scenario "A run's limits keep their order: its wait, its lease, Langy's turn ceiling" */
  it("waits 25 minutes, leases 35, and Langy's turn ceiling outlasts both", () => {
    expect(INSIGHT_DAILY_RUN_TURN_WAIT_MS).toBe(25 * MINUTE);
    expect(INSIGHT_DAILY_RUN_LEASE_MS).toBe(35 * MINUTE);
    expect(INSIGHT_DAILY_RUN_TURN_WAIT_MS).toBeLessThan(INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS);
    expect(INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS).toBeLessThan(INSIGHT_DAILY_RUN_LEASE_MS);
    expect(INSIGHT_DAILY_RUN_LEASE_MS).toBeLessThan(LANGY_TURN_CEILING_MS);
  });

  it("keeps the held key five minutes past the lease, and a run lost after 80 minutes", () => {
    expect(INSIGHT_DAILY_RUN_HELD_KEY_MIN_REMAINING_MS).toBe(
      INSIGHT_DAILY_RUN_LEASE_MS + 5 * MINUTE,
    );
    expect(INSIGHT_DAILY_RUN_EXPIRY_MS).toBe(80 * MINUTE);
    expect(INSIGHT_DAILY_RUN_EXPIRY_MS).toBeGreaterThan(2 * INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS);
  });
});

describe("INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS", () => {
  /** @scenario "An operator can change how long a run waits, never past its lease" */
  it("waits 25 minutes when unset, blank, zero, negative or not a number", () => {
    for (const value of [undefined, "", " ", "0", "-5", "soon"]) {
      expect(turnWaitFrom({ INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS: value })).toBe(25 * MINUTE);
    }
  });

  /** @scenario "An operator can change how long a run waits, never past its lease" */
  it("takes a shorter or longer wait in milliseconds, up to five minutes inside the lease", () => {
    expect(turnWaitFrom({ INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS: "600000" })).toBe(10 * MINUTE);
    expect(turnWaitFrom({ INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS: String(28 * MINUTE) })).toBe(
      28 * MINUTE,
    );
    expect(turnWaitFrom({ INSIGHT_DAILY_RUN_TURN_TIMEOUT_MS: String(90 * MINUTE) })).toBe(
      30 * MINUTE,
    );
  });
});
