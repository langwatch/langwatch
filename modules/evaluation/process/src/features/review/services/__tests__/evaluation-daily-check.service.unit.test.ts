/** @see modules/evaluation/specs/online-evaluation-daily-checks.feature */
import type { MonitorApi, MonitorPlace } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { runDailyCheckTick } from "../../../../eventing/evaluation-daily-check.intent.ts";
import { MemoryEvaluationDailyCheckRepository } from "../../../../repositories/memory/memory.evaluation-daily-check.repository.ts";
import { DAILY_CHECK_TICK_MS } from "../../../../rules/evaluation-daily-check.rules.ts";
import { EvaluationDailyCheckService } from "../evaluation-daily-check.service.ts";
import {
  DAY_MS,
  DUE,
  judgeMonitor,
  KEY,
  NOW,
  runOf,
  setUpChecks,
  STRONG,
  TODAY,
  VERSION,
} from "./evaluation-daily-check.fixtures.ts";

const MIDNIGHT = Date.parse("2026-12-26T00:00:00.000Z");

const thumbsCheck = {
  kind: "thumbs" as const,
  day: TODAY,
  evaluatorVersion: VERSION,
  compared: 0,
  agreed: 0,
  note: null,
  createdAtMs: NOW,
};

function clockOver({
  places,
  flagOff = [],
}: {
  places: MonitorPlace[];
  flagOff?: readonly string[];
}) {
  const checks = MemoryEvaluationDailyCheckRepository.create();
  const service = EvaluationDailyCheckService.create({
    checks,
    monitors: createApiFixture<MonitorApi>({
      listOnMessageMonitors: async ({ afterId, limit }) =>
        places.filter(({ id }) => id > (afterId ?? "")).slice(0, limit),
    }),
    flag: { isOn: async (projectId) => !flagOff.includes(projectId) },
    rejudge: { run: async () => undefined },
    traces: { findThumbsDownTraceIds: async () => [] },
    runs: { findTraceEvaluations: (async () => []) as never },
    authz: { authorizeInternal: (async () => ({})) as never },
  });
  const sent: string[] = [];
  const tick = (nowMs: number) =>
    runDailyCheckTick({
      findDue: (input) => service.findDue(input),
      sendRun: async ({ monitorId }) => {
        sent.push(monitorId);
      },
    })({ scheduledFor: nowMs });
  return { checks, tick, sent };
}

describe("the daily checks' clock", () => {
  /** @scenario "Each evaluation is checked once a UTC day" */
  it("sends one check per evaluation that has none yet, where the editor is on", async () => {
    const { checks, tick, sent } = clockOver({
      places: [
        { id: "monitor-checked", projectId: "project-on" },
        { id: "monitor-open", projectId: "project-on" },
        { id: "monitor-without-editor", projectId: "project-off" },
      ],
      flagOff: ["project-off"],
    });
    await checks.saveCheck({
      ...thumbsCheck,
      projectId: "project-on",
      monitorId: "monitor-checked",
    });

    await tick(NOW);

    expect(sent).toEqual(["monitor-open"]);
  });

  /** @scenario "The day's checks are spread over its first hours" */
  it("sends a part each hour, and all by the sixth", async () => {
    const places = Array.from({ length: 1_200 }, (_, index) => ({
      id: `monitor-${String(index).padStart(5, "0")}`,
      projectId: "project-on",
    }));
    const { checks, tick, sent } = clockOver({ places });

    for (let hour = 0; hour < 6; hour += 1) {
      const before = sent.length;
      await tick(MIDNIGHT + hour * DAILY_CHECK_TICK_MS);
      const now = sent.slice(before);
      expect(now.length).toBeGreaterThan(0);
      expect(now.length).toBeLessThan(places.length / 2);
      for (const monitorId of now) {
        await checks.saveCheck({ ...thumbsCheck, projectId: "project-on", monitorId });
      }
    }

    expect(sent.toSorted()).toEqual(places.map(({ id }) => id));
  });

  /** @scenario "Old checks are deleted" */
  it("deletes the checks and answers of more than 90 days ago", async () => {
    const { checks, tick } = clockOver({ places: [] });
    const answer = {
      ...KEY,
      traceId: "trace-1",
      evaluatorVersion: VERSION,
      model: STRONG,
      agreement: "agrees" as const,
      passed: true,
      label: null,
      error: null,
      costUsd: 0.01,
    };
    for (const [day, age] of [
      ["2026-09-26", 91],
      ["2026-12-01", 25],
    ] as const) {
      const createdAtMs = NOW - age * DAY_MS;
      await checks.saveCheck({ ...thumbsCheck, ...KEY, day, createdAtMs });
      await checks.saveAuditResult({ ...answer, evaluationId: day, day, createdAtMs });
    }

    await tick(NOW);

    const left = await checks.findChecks({ ...KEY, kind: "thumbs", limit: 10 });
    expect(left.map(({ day }) => day)).toEqual(["2026-12-01"]);
    expect(checks.results.map(({ day }) => day)).toEqual(["2026-12-01"]);
  });
});

describe("the thumbs check", () => {
  /** @scenario "Thumbs down are compared with the judge's answers" */
  it("keeps how many of the thumbs down the judge failed too", async () => {
    const { daily, lastCheck } = setUpChecks({
      thumbsDown: ["trace-1", "trace-2", "trace-3"],
      runs: [
        runOf({ traceId: "trace-1", evaluationId: "evaluation-1", passed: false }),
        runOf({ traceId: "trace-2", evaluationId: "evaluation-2", passed: false }),
        runOf({ traceId: "trace-3", evaluationId: "evaluation-3", passed: true }),
      ],
    });

    await daily.run(DUE);

    expect(await lastCheck("thumbs")).toMatchObject({ day: TODAY, compared: 3, agreed: 2 });
  });

  /** @scenario "Only a pass or a fail of the running version counts" */
  it("counts no older version, no score and no trace it did not judge", async () => {
    const { daily, lastCheck } = setUpChecks({
      thumbsDown: ["trace-1", "trace-2", "trace-3"],
      runs: [
        runOf({ traceId: "trace-1", evaluatorVersion: VERSION - 1, passed: false }),
        runOf({ traceId: "trace-2", evaluationId: "evaluation-2", passed: null, score: 0.2 }),
      ],
    });

    await daily.run(DUE);

    expect(await lastCheck("thumbs")).toMatchObject({ compared: 0, agreed: 0 });
  });

  /** @scenario "Thumbs that cannot be read leave the day unchecked" */
  it("keeps no check when the thumbs cannot be read, and one once they can", async () => {
    const { state, daily, lastCheck } = setUpChecks();
    state.thumbsFail = true;
    await daily.run(DUE);
    expect(await lastCheck("thumbs")).toBeUndefined();

    state.thumbsFail = false;
    await daily.run(DUE);
    expect(await lastCheck("thumbs")).toMatchObject({ day: TODAY });
  });

  it("checks nothing on an evaluation switched off since the tick", async () => {
    const { daily, lastCheck } = setUpChecks({ monitor: judgeMonitor({ enabled: false }) });

    await daily.run(DUE);

    expect(await lastCheck("thumbs")).toBeUndefined();
  });
});
