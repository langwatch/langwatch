import type { ServingRosterEntry } from "@langwatch/upgrade";
import type { PreRosterHistory } from "@langwatch/upgrade/serving-roster";
import { describe, expect, it } from "vitest";

import { OldWritersGoneService } from "../old-writers-gone.service.ts";

const STEP = "topic:move-daily-to-evaluation";
const GRACE_MS = 30 * 60_000;
const UPGRADED_AT = new Date("2026-12-22T10:00:00Z");
const minutesAfterUpgrade = (minutes: number) => new Date(UPGRADED_AT.getTime() + minutes * 60_000);

function processShipping(steps: string[]): ServingRosterEntry {
  return {
    processId: "p",
    role: "worker",
    image: "i",
    release: null,
    steps,
    startedAt: UPGRADED_AT,
    heartbeatAt: UPGRADED_AT,
  };
}

/** An installation whose ledger was seeded by this upgrade, asked at `now`. */
function historyAt(now: Date): PreRosterHistory {
  return {
    now,
    seededFromExistingAt: new Date(UPGRADED_AT.getTime() - 60_000),
    rollbacksAt: [],
    assertionsAt: [],
    upgradesFinishedAt: [UPGRADED_AT],
  };
}

const isGone = ({ roster, history }: { roster: ServingRosterEntry[]; history: PreRosterHistory }) =>
  OldWritersGoneService.create({
    ledger: { findLiveRoster: async () => roster, findPreRosterHistory: async () => history },
    staleAfterMs: 600_000,
    graceMs: GRACE_MS,
  }).isGoneFor({ stepId: STEP });

describe("old writers gone", () => {
  describe("when an installation has just upgraded from a release older than the roster", () => {
    /** @scenario "A tenant step waits for a release too old to announce itself" */
    it("waits for the grace, then for every live process to ship the step", async () => {
      const roster = [processShipping([STEP])];

      expect(await isGone({ roster, history: historyAt(minutesAfterUpgrade(29)) })).toBe(false);
      expect(await isGone({ roster, history: historyAt(minutesAfterUpgrade(30)) })).toBe(true);
    });
  });

  describe("when a live process does not ship the step", () => {
    /** @scenario "A tenant step waits for a release too old to announce itself" */
    it("is not gone, whatever the grace", async () => {
      const roster = [processShipping([STEP]), processShipping([])];

      expect(await isGone({ roster, history: historyAt(minutesAfterUpgrade(120)) })).toBe(false);
    });
  });
});
