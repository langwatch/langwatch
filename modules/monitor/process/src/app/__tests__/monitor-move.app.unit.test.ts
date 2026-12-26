/**
 * @vitest-environment node
 * A moved query stays the move's mapping of the monitor: a later write that sends no query and
 * changes what it maps from clears it, and the flag-off predicate recognises only a moved query.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import {
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  monitorSchema,
  QUERY_ONLY_PRECONDITION,
  queryRunsAsPreconditions,
  type Monitor,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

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
const QUIET_END = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 };
const CONVERSATION_END_PLAN = deriveMonitorMatchPlan({
  level: "conversation",
  conditions: [],
  selections: [],
  endRule: QUIET_END,
  endConditions: [],
});
const ORIGIN_IS_APPLICATION = [{ field: "traces.origin", rule: "is", value: "application" }];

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

function movedConversation(overrides: Partial<Monitor> = {}): Monitor {
  return movedMonitor({
    level: "thread",
    threadIdleTimeout: 300,
    preconditions: ORIGIN_IS_APPLICATION,
    query: MONITOR_MOVED_CONVERSATION_QUERY,
    endRule: QUIET_END,
    matchPlan: CONVERSATION_END_PLAN,
    ...overrides,
  });
}

function harness({ editor, seed = movedMonitor() }: { editor: boolean; seed?: Monitor }) {
  const repository = MemoryMonitorRepository.create({ seed: [{ ...seed, evaluator: null }] });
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
  /** @scenario "Editing a moved evaluation so the move would not map it clears the moved query" */
  it.each([false, true])(
    "clears a trace-level moved query when it becomes a guardrail (editor %s)",
    async (editor) => {
      const { app, stored } = harness({ editor });

      await app.patch({
        id: "monitor-moved",
        projectId: PROJECT,
        changes: { executionMode: "AS_GUARDRAIL" },
      });

      expect(await stored()).toMatchObject({ query: null, matchPlan: null });
    },
  );

  /** @scenario "Editing a moved evaluation so the move would not map it clears the moved query" */
  it.each([false, true])(
    "clears a conversation's query, end rule and plan when the idle timeout changes (editor %s)",
    async (editor) => {
      const { app, stored } = harness({ editor, seed: movedConversation() });

      await app.patch({
        id: "monitor-moved",
        projectId: PROJECT,
        changes: { threadIdleTimeout: 600 },
      });

      expect(await stored()).toMatchObject({
        query: null,
        endRule: null,
        matchPlan: null,
        threadIdleTimeout: 600,
        preconditions: ORIGIN_IS_APPLICATION,
      });
    },
  );

  /** @scenario "Editing a moved evaluation so the move would not map it clears the moved query" */
  it("still refuses an end rule the write sends itself while the editor flag is off", async () => {
    const { app, stored } = harness({ editor: false, seed: movedConversation() });
    const endRule = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 10 };

    const refused: unknown = await app
      .patch({
        id: "monitor-moved",
        projectId: PROJECT,
        changes: { threadIdleTimeout: 600, endRule },
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

    expect(refused).toMatchObject({
      code: "validation_error",
      meta: { issues: [expect.objectContaining({ code: "query_fields_unavailable" })] },
    });
    expect(await stored()).toMatchObject({
      query: MONITOR_MOVED_CONVERSATION_QUERY,
      endRule: QUIET_END,
      threadIdleTimeout: 300,
    });
  });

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

  /** @scenario "A write that keeps the preconditions keeps the moved query" */
  it.each([false, true])(
    "keeps them when other readable preconditions are written (editor %s)",
    async (editor) => {
      const { app, stored } = harness({ editor, seed: movedConversation() });
      const preconditions = [{ field: "input", rule: "contains", value: "refund" }];

      await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { preconditions } });

      expect(await stored()).toMatchObject({
        preconditions,
        query: MONITOR_MOVED_CONVERSATION_QUERY,
        endRule: QUIET_END,
        matchPlan: CONVERSATION_END_PLAN,
        threadIdleTimeout: 300,
      });
    },
  );
});

describe("whether a query match answers to the preconditions", () => {
  const olderQueryRow = () =>
    harness({ editor: true, seed: movedMonitor({ preconditions: ORIGIN_IS_APPLICATION }) });

  /** @scenario "A write that names the preconditions makes a query match answer to them" */
  it("leaves an older query row unmarked on a patch that does not name them", async () => {
    const { app, stored } = olderQueryRow();

    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });

    expect((await stored())?.preconditionsAfterQuery).not.toBe(true);
  });

  /** @scenario "A write that names the preconditions makes a query match answer to them" */
  it("marks it once a write names the preconditions", async () => {
    const { app, stored } = olderQueryRow();

    await app.patch({
      id: "monitor-moved",
      projectId: PROJECT,
      changes: { preconditions: ORIGIN_IS_APPLICATION },
    });
    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });

    expect(await stored()).toMatchObject({ name: "Renamed", preconditionsAfterQuery: true });
  });

  /** @scenario "A write that names the preconditions makes a query match answer to them" */
  it("marks a monitor that gets its first query from a patch that does not name them", async () => {
    const { app, stored } = harness({
      editor: true,
      seed: movedMonitor({ preconditions: ORIGIN_IS_APPLICATION, query: null, matchPlan: null }),
    });

    await app.patch({
      id: "monitor-moved",
      projectId: PROJECT,
      changes: { query: MONITOR_MOVED_QUERY },
    });

    expect(await stored()).toMatchObject({
      query: MONITOR_MOVED_QUERY,
      preconditions: ORIGIN_IS_APPLICATION,
      preconditionsAfterQuery: true,
    });
  });
});

describe("an evaluation written with a query the old path cannot judge", () => {
  const editorQuery = () =>
    harness({
      editor: true,
      seed: movedMonitor({ query: "SELECT TraceId FROM traces WHERE TraceName = 'checkout'" }),
    });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it("stores the query-only precondition once, and never shows it to a reader", async () => {
    const { app, stored } = editorQuery();

    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });
    await app.patch({
      id: "monitor-moved",
      projectId: PROJECT,
      changes: { preconditions: ORIGIN_IS_APPLICATION },
    });
    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Again" } });

    expect((await stored())?.preconditions).toEqual([
      ...ORIGIN_IS_APPLICATION,
      QUERY_ONLY_PRECONDITION,
    ]);
    const shown = await app.getForReaders({ id: "monitor-moved", projectId: PROJECT });
    expect(shown.preconditions).toEqual(ORIGIN_IS_APPLICATION);
  });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it("drops it once the query is cleared", async () => {
    const { app, stored } = editorQuery();

    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });
    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { query: null } });

    expect((await stored())?.preconditions).toEqual([]);
  });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it("keeps it when its experiment is published again, over a write in between", async () => {
    const experimentId = "experiment-1";
    const editorRow = movedMonitor({
      experimentId,
      query: "SELECT TraceId FROM traces WHERE TraceName = 'checkout'",
      preconditions: [QUERY_ONLY_PRECONDITION],
    });
    const repository = MemoryMonitorRepository.create({
      seed: [{ ...editorRow, evaluator: null }],
    });
    const findAll = vi.spyOn(repository, "findAll");
    findAll.mockResolvedValueOnce([{ ...editorRow, query: null, evaluator: null }]);
    const app = createMonitorTestApp({
      repositories: createMonitorTestRepositories(repository),
      analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
    });

    const shown = await app.upsertForExperiment({
      projectId: PROJECT,
      experimentId,
      name: "Published again",
      checkType: "langevals/llm_boolean",
      slug: "politeness",
      preconditions: ORIGIN_IS_APPLICATION,
      parameters: {},
      mappings: {},
      sample: 1,
      enabled: true,
      executionMode: "ON_MESSAGE",
    });

    expect(shown.preconditions).toEqual(ORIGIN_IS_APPLICATION);
    const after = await repository.findById({ id: "monitor-moved", projectId: PROJECT });
    expect(after).toMatchObject({
      name: "Published again",
      query: editorRow.query,
      preconditions: [...ORIGIN_IS_APPLICATION, QUERY_ONLY_PRECONDITION],
    });
  });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it.each([
    {
      changed: "query",
      stored: { query: null, matchPlan: null },
      read: { query: "SELECT TraceId FROM traces" },
      preconditions: [],
    },
    {
      changed: "daily cap",
      stored: { dailyCapUsd: 5, updatedAt: new Date("2026-12-02T00:00:00.000Z") },
      read: { dailyCapUsd: null, updatedAt: new Date("2026-12-01T00:00:00.000Z") },
      preconditions: [QUERY_ONLY_PRECONDITION],
    },
  ])("derives the mark from the $changed the write keeps, not a stale read", async (race) => {
    const repository = MemoryMonitorRepository.create({
      seed: [{ ...movedMonitor(race.stored), evaluator: null }],
    });
    let staleReads = 1;
    const racing = new Proxy(repository, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property !== "findAllByIds") return value.bind(target);
        return async (input: { monitorIds: string[]; projectId: string }) => {
          const rows = await target.findAllByIds(input);
          if (staleReads-- <= 0) return rows;
          return rows.map((row) => ({ ...row, ...race.read }));
        };
      },
    });
    const app = createMonitorTestApp({
      repositories: createMonitorTestRepositories(racing),
      analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
    });

    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });

    const after = await repository.findById({ id: "monitor-moved", projectId: PROJECT });
    expect(after).toMatchObject({ name: "Renamed", preconditions: race.preconditions });
    expect(after?.query).toBe(movedMonitor(race.stored).query);
  });
});

describe("a patch written after the move changed the check type", () => {
  const raced = () => {
    const repository = MemoryMonitorRepository.create({
      seed: [{ ...movedMonitor(), evaluator: null }],
    });
    // The move writes between the patch's first read and its write.
    const racing = new Proxy(repository, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property !== "update") return value.bind(target);
        return async (input: Parameters<MemoryMonitorRepository["update"]>[0]) => {
          const before = movedMonitor();
          await target.recordMove({
            id: before.id,
            projectId: PROJECT,
            revision: fromDate(before.updatedAt),
            readCheckType: before.checkType,
            checkType: "langevals/llm_category",
          });
          return target.update(input);
        };
      },
    });
    const app = createMonitorTestApp({
      repositories: createMonitorTestRepositories(racing),
      analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
    });
    const stored = () => repository.findById({ id: "monitor-moved", projectId: PROJECT });
    return { app, stored };
  };

  /** @scenario "A patch that does not name the check type keeps the one the move wrote" */
  it("keeps the moved check type on a rename", async () => {
    const { app, stored } = raced();

    await app.patch({ id: "monitor-moved", projectId: PROJECT, changes: { name: "Renamed" } });

    expect(await stored()).toMatchObject({ name: "Renamed", checkType: "langevals/llm_category" });
  });

  /** @scenario "A patch that does not name the check type keeps the one the move wrote" */
  it("leaves a system-created evaluation system-created on a rename", async () => {
    const before = movedMonitor({ systemCreated: true });
    const repository = MemoryMonitorRepository.create({ seed: [{ ...before, evaluator: null }] });
    // The move writes between the patch's own read and the save's.
    const racing = new Proxy(repository, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property !== "findAllByIds") return value.bind(target);
        return async (input: Parameters<MemoryMonitorRepository["findAllByIds"]>[0]) => {
          await target.recordMove({
            id: before.id,
            projectId: PROJECT,
            revision: fromDate(before.updatedAt),
            readCheckType: before.checkType,
            checkType: "langevals/llm_category",
          });
          return target.findAllByIds(input);
        };
      },
    });
    const app = createMonitorTestApp({
      repositories: createMonitorTestRepositories(racing),
      analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
    });

    await app.patch({ id: before.id, projectId: PROJECT, changes: { name: "Renamed" } });

    expect(await repository.findById({ id: before.id, projectId: PROJECT })).toMatchObject({
      name: "Renamed",
      checkType: "langevals/llm_category",
      systemCreated: true,
    });
  });

  /** @scenario "A patch that does not name the check type keeps the one the move wrote" */
  it("writes the check type a patch names", async () => {
    const { app, stored } = raced();

    await app.patch({
      id: "monitor-moved",
      projectId: PROJECT,
      changes: { checkType: "langevals/llm_score" },
    });

    expect(await stored()).toMatchObject({ checkType: "langevals/llm_score" });
  });
});

describe("queryRunsAsPreconditions", () => {
  /** @scenario "A moved query runs as its preconditions while the editor flag is off" */
  it("holds only for the move's mapping of the monitor's own level, preconditions and idle timeout", () => {
    expect(queryRunsAsPreconditions(movedMonitor())).toBe(true);
    expect(queryRunsAsPreconditions(movedMonitor({ preconditions: ORIGIN_IS_APPLICATION }))).toBe(
      true,
    );
    expect(queryRunsAsPreconditions(movedConversation())).toBe(true);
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
    expect(queryRunsAsPreconditions(movedConversation({ threadIdleTimeout: 600 }))).toBe(false);
    expect(
      queryRunsAsPreconditions(
        movedConversation({ endRule: { ...QUIET_END, onEndedAttribute: true } }),
      ),
    ).toBe(false);
    expect(queryRunsAsPreconditions(movedConversation({ threadIdleTimeout: null }))).toBe(false);
  });
});
