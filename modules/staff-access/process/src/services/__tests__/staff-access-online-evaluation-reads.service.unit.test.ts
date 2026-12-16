/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  platformPeers,
  platformPeerState,
} from "../../app/__tests__/support/staff-access-platform-peers.ts";
import {
  emptyFireLagFigures,
  addFireLag,
  foldVersionCoverage,
} from "../../rules/staff-access-online-evaluation.rules.ts";
import {
  ALERT_FIRES_READ,
  StaffAccessOnlineEvaluationReadsService,
} from "../staff-access-online-evaluation-reads.service.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");
const MINUTE_MS = 60_000;

function readsOver(state = platformPeerState()) {
  return {
    state,
    reads: StaffAccessOnlineEvaluationReadsService.create({
      evaluations: platformPeers.versionCoverage(state),
      automations: platformPeers.automations(state),
      traces: platformPeers.traceStarts(state),
    }),
  };
}

describe("the evaluation alert age buckets", () => {
  /** @scenario "automation.alert_fire_lag counts each trace age at its bucket's lower edge" */
  it("counts each age at its bucket's lower edge, over 1 hour as the sum of the two above", () => {
    const figures = emptyFireLagFigures();
    for (const age of [0, 5 * MINUTE_MS, 60 * MINUTE_MS, 24 * 60 * MINUTE_MS]) {
      addFireLag({ figures, firedAt: 1_000_000_000_000, startedAt: 1_000_000_000_000 - age });
    }
    addFireLag({ figures, firedAt: 1_000_000_000_000, startedAt: undefined });

    expect(figures).toEqual({
      fires: 5,
      under5Minutes: 1,
      from5To60Minutes: 1,
      over1Hour: 2,
      from1To24Hours: 1,
      over24Hours: 1,
      traceNotFound: 1,
    });
  });

  it("counts a trace that started after its alert as under five minutes", () => {
    const figures = emptyFireLagFigures();

    addFireLag({ figures, firedAt: 1_000, startedAt: 2_000 });

    expect(figures.under5Minutes).toBe(1);
  });
});

describe("the version coverage fold", () => {
  it("sums stored types that share a plain word", () => {
    const row = { runs: 3, versionedRuns: 1, unversionedRuns: 2, evaluators: 1 };
    const folded = foldVersionCoverage({
      types: [
        { evaluatorType: "a", ...row, versionedEvaluators: 1, mixedEvaluators: 1 },
        { evaluatorType: "b", ...row, versionedEvaluators: 0, mixedEvaluators: 0 },
      ],
      plainTypeOf: () => "other",
    });

    expect(folded).toEqual([
      {
        evaluatorType: "other",
        runs: 6,
        versionedRuns: 2,
        unversionedRuns: 4,
        evaluators: 2,
        versionedEvaluators: 1,
        mixedEvaluators: 1,
      },
    ]);
  });

  it("answers a null share when the range has no runs", async () => {
    const { state, reads } = readsOver();
    state.versionCoverage = { types: [], unreadServers: 0 };

    const answered = await reads.versionCoverage({
      input: { since: "2026-11-01T00:00:00Z" },
      at: AT,
    });

    expect(answered).toMatchObject({ runs: 0, versionedShare: null, types: { total: 0 } });
  });
});

describe("the alert fire lag read", () => {
  /** @scenario "automation.alert_fire_lag says when the range held more alerts than one read takes" */
  it("answers truncated and counts only the newest alerts one read takes", async () => {
    const { state, reads } = readsOver();
    const firedAt = Date.parse("2026-11-02T09:00:00Z");
    state.alertFires = Array.from({ length: ALERT_FIRES_READ + 5 }, (_, index) => ({
      projectId: "org_acme_project",
      triggerId: "trigger_a",
      traceId: `trace_${index}`,
      firedAt,
    }));

    const answered = await reads.alertFireLag({
      input: { since: "2026-11-01T00:00:00Z" },
      at: AT,
    });

    expect(answered).toMatchObject({
      truncated: true,
      fires: ALERT_FIRES_READ,
      traceNotFound: ALERT_FIRES_READ,
    });
    expect(state.traceStartAsks.map((ask) => ask.traceIds.length)).toEqual(
      Array.from({ length: ALERT_FIRES_READ / 1_000 }, () => 1_000),
    );
  });

  it("answers no fires and reads no trace when no evaluation alert was sent", async () => {
    const { state } = readsOver();
    state.alertFires = [];
    const reads = StaffAccessOnlineEvaluationReadsService.create({
      evaluations: createApiFixture({}),
      automations: platformPeers.automations(state),
      traces: createApiFixture({}),
    });

    const answered = await reads.alertFireLag({
      input: { since: "2026-11-01T00:00:00Z" },
      at: AT,
    });

    expect(answered).toMatchObject({
      truncated: false,
      fires: 0,
      days: { total: 0 },
      projects: { total: 0 },
    });
  });
});

describe("a version coverage page read on later", () => {
  /** @scenario "evaluators.version_coverage pages read the range the first page read" */
  it("reads the first page's range end again, and refuses a cursor sent with another end", async () => {
    const { state, reads } = readsOver();
    const since = "2026-11-01T00:00:00Z";

    const first = await reads.versionCoverage({ input: { since, limit: 1 }, at: AT });
    const cursor = first.types.nextCursor ?? "";
    await reads.versionCoverage({
      input: { since, limit: 1, cursor },
      at: AT.add({ hours: 2 }),
    });

    expect(state.versionCoverageAsks.map((ask) => ask.until)).toEqual([
      AT.epochMilliseconds,
      AT.epochMilliseconds,
    ]);
    await expect(
      reads.versionCoverage({
        input: { since, until: "2026-11-02T09:00:00Z", limit: 1, cursor },
        at: AT,
      }),
    ).rejects.toMatchObject({ code: "staff_function_bad_cursor" });
  });
});
