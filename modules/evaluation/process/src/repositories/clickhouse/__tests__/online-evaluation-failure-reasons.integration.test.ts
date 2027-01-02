/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results.feature
 * The Results tab's failure reasons, read on the migrated `evaluation_runs` through the routed
 * member and its tenant guard.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import { MonitorNotFoundError, type MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildMonitor } from "../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { MemoryProviderSpendChannel } from "../../../channels/memory/memory.provider-spend.channel.ts";
import { EvaluationEditorFlagService } from "../../../features/execution/services/evaluation-editor-flag.service.ts";
import { OnlineEvaluationResultsService } from "../../../features/results/services/online-evaluation-results.service.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../memory/memory.evaluation-batch-window.repository.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../online-evaluation-results.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const suffix = generate("test").toString();
const tenantId = `test-failure-reasons-${suffix}`;
const MIXED = `mixed-${suffix}`;
const MANY = `many-${suffix}`;
const CONVERSED = `conversed-${suffix}`;
const REFERENCED = `referenced-${suffix}`;
const CODED = `coded-${suffix}`;
const nowMs = Date.now();

const REFUSED = "The judge model refused the request.";
const TIMED_OUT = "The judge model did not answer within 60 seconds.";
const NOTHING_TO_JUDGE = "Instant Evals skipped this evaluation: nothing_to_judge";
const NO_OUTPUT = "The trace had no output to judge.";
const CALL_FAILED = "The judge model call failed.";
const LONG_ERROR = `The judge answered in a shape it could not read. ${"x".repeat(250)}`;

type Seed = {
  evaluatorId: string;
  hoursAgo: number;
  status: "processed" | "error" | "skipped";
  error?: string | null;
  details?: string | null;
  reason?: string;
  passed?: number | null;
  evaluationId?: string;
  updatedLaterMs?: number;
  conversationId?: string;
};

function row(seed: Seed) {
  const scheduledAt = new Date(nowMs - seed.hoursAgo * HOUR_MS);
  return {
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: tenantId,
    EvaluationId: seed.evaluationId ?? `eval-${generate("test").toString()}`,
    Version: "1",
    EvaluatorId: seed.evaluatorId,
    EvaluatorType: "langevals/test",
    TraceId: `trace-${generate("test").toString()}`,
    Status: seed.status,
    Passed: seed.passed ?? null,
    Error: seed.error ?? null,
    Details: seed.details ?? null,
    Reason: seed.reason ?? null,
    IsGuardrail: 0,
    ScheduledAt: scheduledAt,
    UpdatedAt: new Date(scheduledAt.getTime() + (seed.updatedLaterMs ?? 0)),
    LastProcessedEventId: `event-${generate("test").toString()}`,
    Origin: "online",
    ConversationId: seed.conversationId ?? null,
  };
}

const times = ({ count, seed }: { count: number; seed: Seed }): Seed[] =>
  Array.from({ length: count }, () => seed);

const JUDGED_AFTER_ERROR = `judged-after-error-${suffix}`;

const SEEDS: Seed[] = [
  { evaluatorId: CODED, hoursAgo: 3, status: "skipped", details: NOTHING_TO_JUDGE },
  {
    evaluatorId: CODED,
    hoursAgo: 2,
    status: "skipped",
    details: NOTHING_TO_JUDGE,
    reason: "nothing_to_judge",
  },
  // An error keeps its cause in the same column, which is no skip code.
  {
    evaluatorId: CODED,
    hoursAgo: 1,
    status: "error",
    error: REFUSED,
    reason: "evaluator_rate_limited",
  },
  ...times({
    count: 3,
    seed: { evaluatorId: MIXED, hoursAgo: 2, status: "error", error: REFUSED },
  }),
  { evaluatorId: MIXED, hoursAgo: 3, status: "error", error: TIMED_OUT },
  ...times({
    count: 2,
    seed: { evaluatorId: MIXED, hoursAgo: 4, status: "skipped", details: NO_OUTPUT },
  }),
  { evaluatorId: MIXED, hoursAgo: 1, status: "processed", passed: 1 },
  // First stored as an error, then judged: only the latest revision counts.
  {
    evaluatorId: MIXED,
    hoursAgo: 5,
    status: "error",
    error: "An error that was retried away.",
    evaluationId: JUDGED_AFTER_ERROR,
  },
  {
    evaluatorId: MIXED,
    hoursAgo: 5,
    status: "processed",
    passed: 1,
    evaluationId: JUDGED_AFTER_ERROR,
    updatedLaterMs: 1_000,
  },
  // Seven distinct errors, the n-th seen n times; the long one only once.
  ...Array.from({ length: 6 }, (_, index) =>
    times({
      count: index + 2,
      seed: {
        evaluatorId: MANY,
        hoursAgo: 2,
        status: "error",
        error: `Error number ${index + 2}.`,
      },
    }),
  ).flat(),
  { evaluatorId: MANY, hoursAgo: 2, status: "error", error: LONG_ERROR },
  // One conversation that failed twice with the same error: it counts once.
  { evaluatorId: CONVERSED, hoursAgo: 3, status: "error", error: REFUSED, conversationId: "c-1" },
  { evaluatorId: CONVERSED, hoursAgo: 1, status: "error", error: REFUSED, conversationId: "c-1" },
  // Four judge failures, each ending with its own log reference: one reason.
  ...Array.from({ length: 4 }, (_, index) => ({
    evaluatorId: REFERENCED,
    hoursAgo: 2,
    status: "error" as const,
    error: `The judge model call failed (reference evaluation_${index}${suffix}).`,
  })),
];

let clickHouse: ClickHouseClient;

function queryClient(): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute<Row>(request: Parameters<QueryDriver["execute"]>[0]) {
      const result = await clickHouse.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json<Row>() };
    },
    async insert() {
      throw new Error("the results read never writes");
    },
    async command() {
      throw new Error("the results read never runs a command");
    },
  };
  return new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
}

function getResults(monitorId: string) {
  const client = queryClient();
  const monitors = [
    ...[MIXED, MANY, REFERENCED, CODED].map((id) =>
      buildMonitor({ id, projectId: tenantId, createdAt: new Date(nowMs - 30 * DAY_MS) }),
    ),
    buildMonitor({
      id: CONVERSED,
      projectId: tenantId,
      createdAt: new Date(nowMs - 30 * DAY_MS),
      level: "thread",
      query: "SELECT TraceId, ConversationId FROM conversations",
    }),
  ];
  const service = OnlineEvaluationResultsService.create({
    budgets: MemoryProviderSpendChannel.create(),
    settingsRecovery: { isDisabled: async () => false },
    retiredJudges: {
      judgesOf: async () => [],
      askedModelOf: async () => ({ model: "openai/gpt-5-mini" }),
    },
    repository: ClickHouseOnlineEvaluationResultsRepository.create({
      resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
      resolveQueryClient: async () => client,
    }),
    windows: MemoryEvaluationBatchWindowRepository.create(),
    monitors: createApiFixture<MonitorApi>({
      list: async () => monitors,
      getById: async ({ id }) => {
        const found = monitors.find((candidate) => candidate.id === id);
        if (!found) throw new MonitorNotFoundError(id);
        return found;
      },
    }),
    readers: {
      protectionsOf: async () => ({
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      }),
    },
    traces: createApiFixture<TraceApi>({}),
    editorFlag: EvaluationEditorFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
    }),
  });
  return service.getResults(
    { projectId: tenantId, monitorId, start: nowMs - 2 * DAY_MS, end: nowMs + 60_000 },
    { id: "user-viewer" },
  );
}

describe.skipIf(!clickHouseUrl)("online evaluation failure reasons on ClickHouse", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await clickHouse.insert({
      table: "evaluation_runs",
      values: SEEDS.map(row),
      format: "JSONEachRow",
    });
  }, 180_000);

  afterAll(async () => {
    if (!clickHouse) return;
    await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  /** @scenario "The Results tab reads the most frequent error and skip reasons with their counts" */
  it("reads each error and skip text with how many results gave it, most frequent first", async () => {
    const results = await getResults(MIXED);

    expect(results.failureReasons).toEqual([
      { status: "error", message: REFUSED, count: 3 },
      { status: "error", message: TIMED_OUT, count: 1 },
      { status: "skipped", message: NO_OUTPUT, count: 2 },
    ]);
  });

  /** @scenario "A failure reason counts each result once, at its latest revision" */
  it("gives no reason for a result judged after an error, and counts a conversation once", async () => {
    const mixed = await getResults(MIXED);
    const conversed = await getResults(CONVERSED);

    expect(mixed.failureReasons?.map((reason) => reason.message)).not.toContain(
      "An error that was retried away.",
    );
    expect(conversed.failureReasons).toEqual([{ status: "error", message: REFUSED, count: 1 }]);
  });

  /** @scenario "Only the five most frequent reasons of each kind are read, each cut at 200 characters" */
  it("reads the five most frequent errors and cuts a long text at 200 characters", async () => {
    const results = await getResults(MANY);

    expect(results.failureReasons?.map((reason) => reason.count)).toEqual([7, 6, 5, 4, 3]);

    const all = await ClickHouseOnlineEvaluationResultsRepository.create({
      resolveClient: async (tenant) => new ClickHouseEvaluationSession(queryClient(), tenant),
    }).findFailureReasons({
      tenantId,
      monitorId: MANY,
      startMs: nowMs - 2 * DAY_MS,
      endMs: nowMs + 60_000,
      limit: 10,
    });
    const long = all.find((reason) => reason.message.startsWith("The judge answered"));
    expect(long?.message).toBe(`${LONG_ERROR.slice(0, 200)}…`);
  });

  /** @scenario "A skip reads the code it was stored with, and an older run's skip reads without one" */
  it("reads a skip's stored code, and none for an error or an older run", async () => {
    const results = await getResults(CODED);
    const latest = await ClickHouseOnlineEvaluationResultsRepository.create({
      resolveClient: async (tenant) => new ClickHouseEvaluationSession(queryClient(), tenant),
    }).findLatestResults({
      tenantId,
      monitorId: CODED,
      startMs: nowMs - 2 * DAY_MS,
      endMs: nowMs + 60_000,
      limit: 10,
    });

    expect(results.failureReasons).toEqual([
      { status: "error", message: REFUSED, count: 1 },
      { status: "skipped", message: NOTHING_TO_JUDGE, count: 2, skipCode: "nothing_to_judge" },
    ]);
    expect(latest.map((one) => [one.status, one.skipCode, one.failureCause])).toEqual([
      ["error", undefined, "evaluator_rate_limited"],
      ["skipped", "nothing_to_judge", undefined],
      ["skipped", undefined, undefined],
    ]);
  });

  /** @scenario "Errors that differ only by their log reference count as one reason" */
  it("reads judge failures that differ only by their reference as one reason", async () => {
    const results = await getResults(REFERENCED);

    expect(results.failureReasons).toEqual([{ status: "error", message: CALL_FAILED, count: 4 }]);
  });
});
