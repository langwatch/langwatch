/**
 * @vitest-environment node
 * A moved query stays its preconditions' mapping: a later write that sends no query and changes
 * them clears it, and the predicate the flag-off runtime honours recognises only a moved query.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import {
  deriveMonitorMatchPlan,
  MONITOR_MOVED_QUERY,
  monitorSchema,
  queryRunsAsPreconditions,
  type Monitor,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const PROJECT = "project-1";
const EVERY_TRACE_PLAN = deriveMonitorMatchPlan({
  level: "trace",
  conditions: [],
  selections: [],
  endRule: null,
  endConditions: [],
});

function movedMonitor(overrides: Partial<Monitor> = {}): Monitor {
  return monitorSchema.parse({
    id: "monitor-moved",
    projectId: PROJECT,
    experimentId: null,
    evaluatorId: null,
    checkType: "langevals/llm_boolean",
    name: "Politeness",
    slug: "politeness",
    executionMode: "ON_MESSAGE",
    enabled: true,
    preconditions: [],
    parameters: {},
    mappings: { mapping: {}, expansions: [] },
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    query: MONITOR_MOVED_QUERY,
    matchPlan: EVERY_TRACE_PLAN,
    ...overrides,
  });
}

function harness({ editor }: { editor: boolean }) {
  const repository = MemoryMonitorRepository.create({
    seed: [{ ...movedMonitor(), evaluator: null }],
  });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = editor;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
  });
  const stored = () => repository.findById({ id: "monitor-moved", projectId: PROJECT });
  return { app, stored };
}

describe("a moved query after a later write", () => {
  /** @scenario "Editing the preconditions of a moved evaluation clears the moved query" */
  it.each([false, true])(
    "clears the query and plan when the preconditions stop judging every trace (editor %s)",
    async (editor) => {
      const { app, stored } = harness({ editor });

      await app.patch({
        id: "monitor-moved",
        projectId: PROJECT,
        changes: { preconditions: [{ field: "input", rule: "contains", value: "refund" }] },
      });

      expect(await stored()).toMatchObject({
        query: null,
        matchPlan: null,
        preconditions: [{ field: "input", rule: "contains", value: "refund" }],
      });
    },
  );

  /** @scenario "A write that keeps the preconditions keeps the moved query" */
  it.each([false, true])("keeps them on a rename (editor %s)", async (editor) => {
    const { app, stored } = harness({ editor });

    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });

    expect(await stored()).toMatchObject({
      name: "Renamed",
      query: MONITOR_MOVED_QUERY,
      matchPlan: EVERY_TRACE_PLAN,
    });
  });
});

describe("queryRunsAsPreconditions", () => {
  /** @scenario "A moved query runs as its preconditions while the editor flag is off" */
  it("holds only for the move's mapping of the monitor's own preconditions", () => {
    expect(queryRunsAsPreconditions(movedMonitor())).toBe(true);
    expect(queryRunsAsPreconditions(movedMonitor({ preconditions: {} }))).toBe(false);
    expect(queryRunsAsPreconditions(movedMonitor({ dailyCapUsd: 5 }))).toBe(false);
    expect(queryRunsAsPreconditions(movedMonitor({ level: "thread" }))).toBe(false);
    expect(queryRunsAsPreconditions(movedMonitor({ executionMode: "AS_GUARDRAIL" }))).toBe(false);
    expect(queryRunsAsPreconditions(movedMonitor({ query: null }))).toBe(false);
    expect(
      queryRunsAsPreconditions(
        movedMonitor({ query: "SELECT TraceId FROM traces WHERE TraceName = 'checkout'" }),
      ),
    ).toBe(false);
    expect(
      queryRunsAsPreconditions(
        movedMonitor({ preconditions: [{ field: "input", rule: "contains", value: "a" }] }),
      ),
    ).toBe(false);
  });
});
