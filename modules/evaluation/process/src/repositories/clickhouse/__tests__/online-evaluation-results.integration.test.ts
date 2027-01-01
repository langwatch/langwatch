/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results.feature
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 * The list and Results tab read on the migrated `evaluation_runs`, through the routed member
 * and its tenant guard, counting the statements each read runs.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  CLICKHOUSE_COLUMNS_QUERY,
  ClickHouseQueryClient,
  type QueryDriver,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import type {
  OnlineEvaluationResultsInput,
  OnlineEvaluationSummariesInput,
} from "@langwatch/evaluation-contract";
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
import { bucketStartOf, bucketStartsIn } from "../../../rules/online-evaluation-results.rules.ts";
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
const tenantId = `test-online-results-${suffix}`;
const otherTenantId = `test-online-results-other-${suffix}`;
const VERDICT = `verdict-${suffix}`;
const SCORED = `scored-${suffix}`;
const LABELLED = `labelled-${suffix}`;
/** A category evaluation switched to Deterministic: Matched falls into the grouped labels. */
const SWITCHED = `switched-${suffix}`;
/** A second online evaluation, whose id an evaluate call on the first one's slug names. */
const SECOND = `second-${suffix}`;
const nowMs = Date.now();
const LATE_COLUMNS = new Set([
  "Origin",
  "EvaluatorVersion",
  "CostUsd",
  "JudgeInputTokens",
  "JudgeCacheReadTokens",
  "ConversationId",
  "BatchPeriodEnd",
]);
/** A conversation-level evaluation: each conversation counts once, at its latest run. */
const CONVERSED = `conversed-${suffix}`;
/** A batch evaluation with a window over traces, then one over conversations. */
const BATCHED = `batched-${suffix}`;
/** A conversation judged twice at one time, the run written last under the lower id. */
const TIED = `tied-${suffix}`;
const TRACES_END = nowMs - 30 * HOUR_MS;
const CONVERSATIONS_END = nowMs - 6 * HOUR_MS;

/** A correction written days after the run it corrects. */
const CORRECTED_LATER_MS = 3 * 24 * 60 * 60 * 1000;

type Seed = {
  tenant?: string;
  evaluatorId: string;
  hoursAgo: number;
  /** An absolute run time, in place of `hoursAgo`. */
  atMs?: number;
  status?: "processed" | "error" | "skipped";
  passed?: number | null;
  score?: number | null;
  label?: string | null;
  origin?: string | null;
  version?: number | null;
  costUsd?: number | null;
  judgeInputTokens?: number | null;
  judgeCacheReadTokens?: number | null;
  evaluationId?: string;
  updatedLaterMs?: number;
  isGuardrail?: boolean;
  conversationId?: string;
  traceId?: string;
  details?: string;
  /** The end of the batch window it was judged in; the run is dated just before it. */
  periodEndMs?: number;
};

function row(seed: Seed) {
  const scheduledAt = new Date(seed.atMs ?? nowMs - seed.hoursAgo * HOUR_MS);
  return {
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: seed.tenant ?? tenantId,
    EvaluationId: seed.evaluationId ?? `eval-${generate("test").toString()}`,
    Version: "1",
    EvaluatorId: seed.evaluatorId,
    EvaluatorType: "langevals/test",
    TraceId: seed.traceId ?? `trace-${generate("test").toString()}`,
    Status: seed.status ?? "processed",
    Score: seed.score ?? null,
    Passed: seed.passed ?? null,
    Label: seed.label ?? null,
    IsGuardrail: seed.isGuardrail ? 1 : 0,
    ScheduledAt: scheduledAt,
    UpdatedAt: new Date(scheduledAt.getTime() + (seed.updatedLaterMs ?? 0)),
    LastProcessedEventId: `event-${generate("test").toString()}`,
    EvaluatorVersion: seed.version ?? null,
    Origin: seed.origin === undefined ? "online" : seed.origin,
    CostUsd: seed.costUsd ?? null,
    JudgeInputTokens: seed.judgeInputTokens ?? null,
    JudgeCacheReadTokens: seed.judgeCacheReadTokens ?? null,
    ConversationId: seed.conversationId ?? null,
    Details: seed.details ?? null,
    BatchPeriodEnd: seed.periodEndMs === undefined ? null : new Date(seed.periodEndMs),
  };
}

const CORRECTED = `corrected-${suffix}`;

const ZONED = `zoned-${suffix}`;
const MINUTE_MS = 60 * 1000;

/** Run times every `stepMinutes` over `[from, to)`, all under the zoned evaluator. */
function runsEvery({ from, to, stepMinutes }: { from: string; to: string; stepMinutes: number }) {
  const times: number[] = [];
  for (let ms = Date.parse(from); ms < Date.parse(to); ms += stepMinutes * MINUTE_MS) {
    times.push(ms);
  }
  return times;
}

/** Runs across a clock change or a local midnight, in the future so no TTL drops them. */
const ZONED_CASES = [
  {
    name: "hours across Lord Howe's half-hour change",
    timeZone: "Australia/Lord_Howe",
    granularity: "hour",
    times: runsEvery({ from: "2027-04-03T12:00:00Z", to: "2027-04-03T18:00:00Z", stepMinutes: 20 }),
  },
  {
    name: "hours across Amsterdam's summer-time change",
    timeZone: "Europe/Amsterdam",
    granularity: "hour",
    times: runsEvery({ from: "2027-03-27T22:00:00Z", to: "2027-03-28T04:00:00Z", stepMinutes: 25 }),
  },
  {
    name: "days across Amsterdam's summer-time change",
    timeZone: "Europe/Amsterdam",
    granularity: "day",
    times: runsEvery({ from: "2027-03-27T20:00:00Z", to: "2027-03-29T02:00:00Z", stepMinutes: 90 }),
  },
  {
    name: "days and weeks across São Paulo's Sunday midnight",
    timeZone: "America/Sao_Paulo",
    granularity: "week",
    times: runsEvery({ from: "2027-01-03T20:00:00Z", to: "2027-01-04T08:00:00Z", stepMinutes: 40 }),
  },
  {
    name: "days across São Paulo's midnight",
    timeZone: "America/Sao_Paulo",
    granularity: "day",
    times: runsEvery({ from: "2027-01-03T20:00:00Z", to: "2027-01-04T08:00:00Z", stepMinutes: 40 }),
  },
] as const;

const ZONED_TIMES = [...new Set(ZONED_CASES.flatMap((zonedCase) => zonedCase.times))];

/** A run of the batch evaluation, dated on its window's last millisecond. */
const batched = (seed: Omit<Seed, "evaluatorId" | "hoursAgo"> & { periodEndMs: number }): Seed => ({
  evaluatorId: BATCHED,
  hoursAgo: 0,
  atMs: seed.periodEndMs - 1,
  ...seed,
});

/** Items sent again keep their latest run: by trace in the first window, then by conversation. */
const BATCH_SEEDS: Seed[] = [
  ...[
    { traceId: "trace-judged", score: 0.9, passed: 1, costUsd: 0.02, updatedLaterMs: 2_000 },
    { traceId: "trace-judged", score: 0.2, passed: 0, costUsd: 0.01, updatedLaterMs: 1_000 },
    { traceId: "trace-refused", status: "skipped" as const, details: "Cap spent." },
    {
      traceId: "trace-refused",
      status: "skipped" as const,
      details: "Cap spent.",
      updatedLaterMs: 1_000,
    },
    { traceId: "trace-first", conversationId: "conv-a", passed: 1 },
    { traceId: "trace-second", conversationId: "conv-a", passed: 1 },
  ].map((seed) => batched({ ...seed, periodEndMs: TRACES_END })),
  ...[
    { traceId: "trace-late", score: 0.7, passed: 1, costUsd: 0.08, updatedLaterMs: 1_000 },
    { traceId: "trace-early", score: 0.1, passed: 0, costUsd: 0.04 },
  ].map((seed) => batched({ ...seed, conversationId: "conv-b", periodEndMs: CONVERSATIONS_END })),
  batched({ traceId: "trace-judged", passed: 1, periodEndMs: CONVERSATIONS_END }),
];

const TIED_SEEDS: Seed[] = [
  { evaluationId: `a-${suffix}`, passed: 1, updatedLaterMs: 1_000 },
  { evaluationId: `b-${suffix}`, passed: 0 },
].map((seed) => ({
  ...seed,
  evaluatorId: TIED,
  hoursAgo: 0,
  atMs: nowMs - HOUR_MS,
  conversationId: "conv-tied",
}));

const SEEDS: Seed[] = [
  ...TIED_SEEDS,
  ...BATCH_SEEDS,
  ...ZONED_TIMES.map((atMs) => ({ evaluatorId: ZONED, hoursAgo: 0, atMs, passed: 1 })),
  { evaluatorId: VERDICT, hoursAgo: 30, passed: 1, version: 7, costUsd: 0.01 },
  { evaluatorId: VERDICT, hoursAgo: 3, passed: 0, version: 8, costUsd: 0.02 },
  { evaluatorId: VERDICT, hoursAgo: 2, passed: 1, version: 8, costUsd: 0.03, origin: "backfill" },
  { evaluatorId: VERDICT, hoursAgo: 2, passed: 0, version: 8, costUsd: 0.5, origin: "audit" },
  { evaluatorId: VERDICT, hoursAgo: 1, passed: 1, origin: null },
  // The legacy evaluate route files a guardrail under the monitor's id, with no origin.
  { evaluatorId: VERDICT, hoursAgo: 1, passed: 0, origin: null, isGuardrail: true },
  { evaluatorId: VERDICT, hoursAgo: 1, status: "error", version: 8 },
  // A run first stored as a fail, then corrected to a pass: only the latest revision counts.
  { evaluatorId: VERDICT, hoursAgo: 4, passed: 0, version: 8, evaluationId: CORRECTED },
  {
    evaluatorId: VERDICT,
    hoursAgo: 4,
    passed: 1,
    version: 8,
    costUsd: 0.04,
    evaluationId: CORRECTED,
    updatedLaterMs: CORRECTED_LATER_MS,
  },
  {
    evaluatorId: SCORED,
    hoursAgo: 5,
    score: 0,
    judgeInputTokens: 2500,
    judgeCacheReadTokens: 2000,
  },
  {
    evaluatorId: SCORED,
    hoursAgo: 5,
    score: 0.5,
    judgeInputTokens: 1500,
    judgeCacheReadTokens: 1000,
  },
  { evaluatorId: SCORED, hoursAgo: 5, score: 1 },
  { evaluatorId: SCORED, hoursAgo: 5, score: 1 },
  { evaluatorId: LABELLED, hoursAgo: 6, label: "refund" },
  { evaluatorId: LABELLED, hoursAgo: 6, label: "refund" },
  { evaluatorId: LABELLED, hoursAgo: 6, label: "billing" },
  ...Array.from({ length: 11 }, (_, index) => `topic-${index}`).flatMap((label) => [
    { evaluatorId: SWITCHED, hoursAgo: 7, label, passed: 0 },
    { evaluatorId: SWITCHED, hoursAgo: 7, label, passed: 0 },
  ]),
  { evaluatorId: SWITCHED, hoursAgo: 2, label: "Matched", passed: 0 },
  { evaluatorId: SWITCHED, hoursAgo: 2, label: "No match", passed: 1 },
  { evaluatorId: SECOND, hoursAgo: 1, passed: 1 },
  // Evaluate calls filed under the second evaluation's id: never its online runs.
  { evaluatorId: SECOND, hoursAgo: 1, passed: 0, origin: "evaluate", costUsd: 0.4 },
  { evaluatorId: SECOND, hoursAgo: 1, passed: 0, origin: "evaluate", isGuardrail: true },
  // A conversation judged, then judged again on resume: the pass is kept, both costs count.
  { evaluatorId: CONVERSED, hoursAgo: 3, passed: 0, costUsd: 0.01, conversationId: "conv-1" },
  { evaluatorId: CONVERSED, hoursAgo: 1, passed: 1, costUsd: 0.02, conversationId: "conv-1" },
  { evaluatorId: CONVERSED, hoursAgo: 2, passed: 0, costUsd: 0.04, conversationId: "conv-2" },
  // Another project's run under the same evaluator id is never read.
  { tenant: otherTenantId, evaluatorId: VERDICT, hoursAgo: 1, passed: 0, costUsd: 9 },
];

let clickHouse: ClickHouseClient;
let statements = 0;

/** A column-list row naming one of the result columns on `evaluation_runs`. */
function isLateColumn(row: unknown): boolean {
  if (typeof row !== "object" || row === null) return false;
  const { table, name } = row as { table?: unknown; name?: unknown };
  return table === "evaluation_runs" && typeof name === "string" && LATE_COLUMNS.has(name);
}

/** The routed member over the migrated server; `hideLate` answers a column list without them. */
function queryClient({ hideLate = false }: { hideLate?: boolean } = {}): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute<Row>(request: Parameters<QueryDriver["execute"]>[0]) {
      const isColumnList = request.sql === CLICKHOUSE_COLUMNS_QUERY;
      if (!isColumnList) statements++;
      const result = await clickHouse.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      const rows = await result.json<Row>();
      return { rows: isColumnList && hideLate ? rows.filter((row) => !isLateColumn(row)) : rows };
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

function repositoryOver(client: ClickHouseQueryClient) {
  return ClickHouseOnlineEvaluationResultsRepository.create({
    resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
    resolveQueryClient: async () => client,
  });
}

/** The recorded windows of the batch evaluation. */
async function batchWindows() {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  for (const periodEndMs of [TRACES_END, CONVERSATIONS_END]) {
    await windows.claim({
      projectId: tenantId,
      monitorId: BATCHED,
      periodStartMs: periodEndMs - DAY_MS,
      periodEndMs,
      nowMs,
      byConversation: periodEndMs === CONVERSATIONS_END,
    });
  }
  return windows;
}

/** The list leaves the batch evaluation out unless `windows` holds its recorded windows. */
function serviceOver(
  client: ClickHouseQueryClient,
  { windows }: { windows?: MemoryEvaluationBatchWindowRepository } = {},
) {
  const monitors = [
    ...[VERDICT, SCORED, LABELLED, SWITCHED].map((id) =>
      buildMonitor({ id, projectId: tenantId, createdAt: new Date(nowMs - 30 * DAY_MS) }),
    ),
    buildMonitor({
      id: CONVERSED,
      projectId: tenantId,
      createdAt: new Date(nowMs - 30 * DAY_MS),
      level: "thread",
      query: "SELECT TraceId, ConversationId FROM conversations",
    }),
    ...(windows ? [buildMonitor({ id: BATCHED, projectId: tenantId, level: "batch" })] : []),
  ];
  const service = OnlineEvaluationResultsService.create({
    budgets: MemoryProviderSpendChannel.create(),
    settingsRecovery: { isDisabled: async () => false },
    retiredJudges: {
      judgesOf: async () => [],
      askedModelOf: async () => ({ model: "openai/gpt-5-mini" }),
    },
    repository: repositoryOver(client),
    windows: windows ?? MemoryEvaluationBatchWindowRepository.create(),
    monitors: createApiFixture<MonitorApi>({
      list: async () => monitors,
      getById: async ({ id }) => {
        const found = monitors.find((candidate) => candidate.id === id);
        if (!found) throw new MonitorNotFoundError(id);
        return found;
      },
    }),
    readers: {
      protectionsOf: async () => ({ canSeeCosts: true }),
    },
    traces: createApiFixture<TraceApi>({}),
    editorFlag: EvaluationEditorFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
    }),
  });
  const by = { id: "user-viewer" };
  return {
    listSummaries: (input: OnlineEvaluationSummariesInput) => service.listSummaries(input, by),
    getResults: (input: OnlineEvaluationResultsInput) => service.getResults(input, by),
  };
}

const window = { start: nowMs - 2 * DAY_MS, end: nowMs + 60_000 };

describe.skipIf(!clickHouseUrl)("online evaluation results on ClickHouse", () => {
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
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherTenantId });
  });

  describe("when the list reads every evaluation", () => {
    /** @scenario "The list reads runs, result and cost per day for every evaluation at once" */
    it("reads all three evaluations' week in one statement", async () => {
      const service = serviceOver(queryClient());
      statements = 0;

      const { evaluations } = await service.listSummaries({ projectId: tenantId });

      expect(statements).toBe(1);
      const byId = new Map(evaluations.map((summary) => [summary.monitorId, summary]));
      expect(byId.get(VERDICT)?.metric).toBe("pass_rate");
      expect(byId.get(SCORED)?.metric).toBe("score");
      expect(byId.get(LABELLED)?.metric).toBe("label");
      for (const summary of evaluations) expect(summary.days.length).toBeGreaterThanOrEqual(7);
      const verdictDays = byId.get(VERDICT)?.days ?? [];
      expect(verdictDays.reduce((sum, day) => sum + day.runs, 0)).toBe(5);
      expect(verdictDays.reduce((sum, day) => sum + (day.costUsd ?? 0), 0)).toBeCloseTo(0.1);
    });
  });

  describe("when a conversation-level evaluation judged a conversation twice", () => {
    /** @scenario "The results count only the latest result of each conversation" */
    it("counts each conversation once at its latest run, and the cost of every run", async () => {
      const service = serviceOver(queryClient());

      const results = await service.getResults({
        projectId: tenantId,
        monitorId: CONVERSED,
        ...window,
      });
      const { evaluations } = await service.listSummaries({ projectId: tenantId });
      const summary = evaluations.find((evaluation) => evaluation.monitorId === CONVERSED);

      expect(results.totals).toMatchObject({ runs: 2, passed: 1, passCount: 2 });
      expect(results.totals.costUsd).toBeCloseTo(0.07);
      expect(summary?.totals).toMatchObject({ runs: 2, passed: 1 });
      expect(summary?.totals.costUsd).toBeCloseTo(0.07);
    });
  });

  describe("when a conversation has two runs of the same time", () => {
    /** @scenario "The results count only the latest result of each conversation" */
    it("counts the one written last, with and without batch windows in the range", async () => {
      const repository = repositoryOver(queryClient());
      const query = {
        tenantId,
        monitorId: TIED,
        startMs: window.start,
        endMs: window.end,
        limit: 5,
        byConversation: true,
      };

      const alone = await repository.findLatestResults(query);
      const batchItems = { conversationSpans: [] };
      const besideBatches = await repository.findLatestResults({ ...query, batchItems });

      expect(alone.map(({ evaluationId }) => evaluationId)).toEqual([`a-${suffix}`]);
      expect(besideBatches).toEqual(alone);
    });
  });

  describe("when a batch evaluation sent an item again in its window", () => {
    /** @scenario "A batch item sent again counts once in the results" */
    it("counts each item once per window at its latest run, and the cost of every run", async () => {
      const service = serviceOver(queryClient(), { windows: await batchWindows() });

      const input = { projectId: tenantId, monitorId: BATCHED, ...window };
      const results = await service.getResults(input);
      const { evaluations } = await service.listSummaries({ projectId: tenantId });
      const summary = evaluations.find((evaluation) => evaluation.monitorId === BATCHED);

      for (const totals of [results.totals, summary?.totals]) {
        expect(totals).toMatchObject({ runs: 5, passed: 5, passCount: 5, skipped: 1 });
        expect(totals?.costUsd).toBeCloseTo(0.15);
      }
    });

    /** @scenario "A batch item sent again counts once in the results" */
    it("counts the other evaluations the same with and without a window in the range", async () => {
      const others = async (service: ReturnType<typeof serviceOver>) => {
        const { evaluations } = await service.listSummaries({ projectId: tenantId });
        return evaluations.flatMap(({ monitorId, totals, days }) =>
          monitorId === BATCHED ? [] : [{ monitorId, totals, days }],
        );
      };
      const alone = await others(serviceOver(queryClient()));
      const windows = await batchWindows();

      expect(alone).toHaveLength(5);
      expect(await others(serviceOver(queryClient(), { windows }))).toEqual(alone);
    });

    /** @scenario "A batch item sent again counts once in the results" */
    it("reads the scores, the reasons and the latest results over the same runs", async () => {
      const repository = repositoryOver(queryClient());
      const query = {
        tenantId,
        monitorId: BATCHED,
        startMs: window.start,
        endMs: window.end,
        batchItems: {
          conversationSpans: [
            { monitorId: BATCHED, firstEndMs: CONVERSATIONS_END, lastEndMs: CONVERSATIONS_END },
          ],
        },
      };

      expect(await repository.findScoreSpread({ ...query, bins: 2 })).toEqual({
        min: 0.7,
        max: 0.9,
        counts: [1, 1],
      });
      expect(await repository.findFailureReasons({ ...query, limit: 5 })).toMatchObject([
        { status: "skipped", message: "Cap spent.", count: 1 },
      ]);
      const latest = await repository.findLatestResults({ ...query, limit: 20 });
      expect(latest.map(({ traceId }) => traceId).toSorted()).toEqual([
        "trace-first",
        "trace-judged",
        "trace-judged",
        "trace-late",
        "trace-refused",
        "trace-second",
      ]);
    });

    /** @scenario "A batch item sent again counts once in the results" */
    it("counts every run on a ClickHouse without the window column", async () => {
      const client = queryClient({ hideLate: true });
      const service = serviceOver(client, { windows: await batchWindows() });

      const { totals } = await service.getResults({
        projectId: tenantId,
        monitorId: BATCHED,
        ...window,
      });

      expect(totals).toMatchObject({ runs: 7, passed: 5, passCount: 7, skipped: 2 });
    });
  });

  describe("when runs recorded judge input and cache read tokens", () => {
    /** @scenario "The prompt cache share is summed from the token columns ClickHouse stores" */
    it("reads the cache read tokens over the input tokens, and none without the columns", async () => {
      const shareOf = async (client: ClickHouseQueryClient) => {
        const { evaluations } = await serviceOver(client).listSummaries({ projectId: tenantId });
        return new Map(evaluations.map((summary) => [summary.monitorId, summary.promptCacheShare]));
      };

      const stored = await shareOf(queryClient());
      expect(stored.get(SCORED)).toBeCloseTo(0.75);
      expect(stored.get(VERDICT)).toBeNull();

      const withoutColumns = await shareOf(queryClient({ hideLate: true }));
      expect(withoutColumns.get(SCORED)).toBeNull();
    });
  });

  describe("when runs of every origin and revision are stored", () => {
    /** @scenario "Audit runs are left out, online and backfill runs count" */
    it("counts the online and backfill runs, never the audit run", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: VERDICT,
        ...window,
      });

      expect(results.totals.runs).toBe(5);
      expect(results.totals.errors).toBe(1);
      expect(results.totals.costUsd).toBeCloseTo(0.1);
    });

    /** @scenario "A run that recorded no origin counts as online" */
    it("counts the run without an origin", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: VERDICT,
        ...window,
      });

      const unversioned = results.versions.find((version) => version.version === null);
      expect(unversioned?.totals).toMatchObject({ runs: 1, passed: 1 });
    });

    /** @scenario "A guardrail filed under the evaluation's id without an origin is left out" */
    it("never counts the guardrail run the legacy evaluate route filed under the monitor", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: VERDICT,
        ...window,
      });

      expect(results.totals.runs).toBe(5);
      const unversioned = results.versions.find((version) => version.version === null);
      expect(unversioned?.totals).toMatchObject({ runs: 1, passed: 1 });
    });

    /** @scenario "An evaluate call's run never counts, whichever evaluation id it is filed under" */
    it("never counts the evaluate runs under either evaluation's id", async () => {
      const buckets = await repositoryOver(queryClient()).findBuckets({
        tenantId,
        monitorIds: [VERDICT, SECOND],
        startMs: window.start,
        endMs: window.end,
        granularity: "day",
        timeZone: "UTC",
        byVersion: false,
      });

      const totalOf = (monitorId: string, key: "runs" | "passed" | "costCount") =>
        buckets
          .filter((bucket) => bucket.monitorId === monitorId)
          .reduce((sum, bucket) => sum + bucket[key], 0);
      expect(totalOf(VERDICT, "runs")).toBe(5);
      expect([totalOf(SECOND, "runs"), totalOf(SECOND, "passed")]).toEqual([1, 1]);
      expect(totalOf(SECOND, "costCount")).toBe(0);
    });

    /** @scenario "Only a run's latest revision counts" */
    it("counts the corrected run once, as a pass", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: VERDICT,
        ...window,
      });

      expect(results.totals.passed).toBe(4);
      expect(results.totals.passRate).toBeCloseTo(0.8);
    });

    /** @scenario "The list says when each evaluation last ran" */
    it("reads when the newest result was written, apart from the time of its trace", async () => {
      const buckets = await repositoryOver(queryClient()).findBuckets({
        tenantId,
        monitorIds: [VERDICT],
        startMs: window.start,
        endMs: window.end,
        granularity: "day",
        timeZone: "UTC",
        byVersion: false,
      });

      const lags = buckets.map((bucket) => bucket.lastJudgedAt - bucket.lastRunAt);
      expect(Math.max(...lags)).toBeGreaterThan(CORRECTED_LATER_MS - 24 * 60 * 60 * 1000);
    });

    /** @scenario "Another project's runs are never read" */
    it("never reads the other project's run under the same evaluator id", async () => {
      const buckets = await repositoryOver(queryClient()).findBuckets({
        tenantId,
        monitorIds: [VERDICT],
        startMs: window.start,
        endMs: window.end,
        granularity: "day",
        timeZone: "UTC",
        byVersion: false,
      });

      const costUsd = buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0);
      expect(costUsd).toBeCloseTo(0.1);
      expect(buckets.reduce((sum, bucket) => sum + bucket.runs, 0)).toBe(5);
    });

    /** @scenario "A ClickHouse without the result columns yet reads its runs as online, unversioned and uncosted" */
    it("reads every run as online, under no version, with its cost unknown", async () => {
      const buckets = await repositoryOver(queryClient({ hideLate: true })).findBuckets({
        tenantId,
        monitorIds: [VERDICT],
        startMs: window.start,
        endMs: window.end,
        granularity: "day",
        timeZone: "UTC",
        byVersion: true,
      });

      expect(buckets.reduce((sum, bucket) => sum + bucket.runs, 0)).toBe(6);
      expect(buckets.every((bucket) => bucket.version === null)).toBe(true);
      expect(buckets.reduce((sum, bucket) => sum + bucket.costCount, 0)).toBe(0);
    });
  });

  describe("when ClickHouse buckets runs in the reader's time zone", () => {
    for (const zonedCase of ZONED_CASES) {
      /**
       * @scenario "Days are cut in the reader's time zone"
       * @scenario "Every run lands on the chart across a half-hour clock change"
       */
      it(`agrees with the chart's own buckets for ${zonedCase.name}`, async () => {
        const { timeZone, granularity, times } = zonedCase;
        const startMs = Math.min(...times);
        const endMs = Math.max(...times) + MINUTE_MS;
        const buckets = await repositoryOver(queryClient()).findBuckets({
          tenantId,
          monitorIds: [ZONED],
          startMs,
          endMs,
          granularity,
          timeZone,
          byVersion: false,
        });

        const expected = new Map<number, number>();
        for (const ms of ZONED_TIMES.filter((time) => time >= startMs && time < endMs)) {
          const start = bucketStartOf({ ms, granularity, timeZone });
          expected.set(start, (expected.get(start) ?? 0) + 1);
        }
        const read = new Map(buckets.map((bucket) => [bucket.start, bucket.runs]));
        expect(read).toEqual(expected);
        const grid = new Set(bucketStartsIn({ startMs, endMs, granularity, timeZone }));
        for (const start of read.keys()) expect(grid.has(start)).toBe(true);
      });
    }
  });

  describe("when the Results tab reads one evaluation", () => {
    /** @scenario "The chart is split by evaluator version" */
    it("gives each version its own result and chart, and counts both in the whole chart", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: VERDICT,
        ...window,
      });

      const byVersion = new Map(results.versions.map((version) => [version.version, version]));
      expect(byVersion.get(7)?.totals).toMatchObject({ runs: 1, passed: 1 });
      expect(byVersion.get(8)?.totals).toMatchObject({ runs: 3, passed: 2 });
      expect(byVersion.get(7)?.firstRunAt).toBeLessThan(byVersion.get(8)?.firstRunAt ?? 0);
      expect(byVersion.get(8)?.series.length).toBeGreaterThan(0);
      expect(results.series.reduce((sum, point) => sum + point.runs, 0)).toBe(5);
    });

    /** @scenario "A category evaluation reads as label shares" */
    it("reads each label's share, most common first", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: LABELLED,
        ...window,
      });

      expect(results.metric).toBe("label");
      expect(results.totals.labels.map(({ label, count }) => [label, count])).toEqual([
        ["refund", 2],
        ["billing", 1],
      ]);
      expect(results.totals.labels[0]?.share).toBeCloseTo(2 / 3);
    });

    /** @scenario "The match count is exact when older labels push Matched into the grouped tail" */
    it("counts the Matched runs before the labels are grouped", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: SWITCHED,
        ...window,
      });

      const shown = results.totals.labels.filter((share) => !share.grouped);
      expect(shown.map((share) => share.label)).not.toContain("Matched");
      expect(results.totals.matched).toBe(1);
    });

    /** @scenario "Scores are spread over ten equal bins" */
    it("counts the scores in ten equal bins from the lowest to the highest", async () => {
      const results = await serviceOver(queryClient()).getResults({
        projectId: tenantId,
        monitorId: SCORED,
        ...window,
      });

      expect(results.scoreHistogram?.min).toBe(0);
      expect(results.scoreHistogram?.max).toBe(1);
      expect(results.scoreHistogram?.bins.map((bin) => bin.count)).toEqual([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 2,
      ]);
      expect(results.totals.meanScore).toBeCloseTo(0.625);
    });
  });
});
