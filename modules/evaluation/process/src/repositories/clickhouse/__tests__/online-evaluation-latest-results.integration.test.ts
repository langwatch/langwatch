/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results.feature
 * The Results tab's latest results, read on the migrated `evaluation_runs` through the routed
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
import type { OnlineEvaluationReviewSampleQuery } from "../../online-evaluation-results.repository.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../online-evaluation-results.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const suffix = generate("test").toString();
const tenantId = `test-latest-results-${suffix}`;
const MANY = `many-${suffix}`;
const REVISED = `revised-${suffix}`;
const VERSIONED = `versioned-${suffix}`;
const JUDGED_TWICE = `judged-twice-${suffix}`;
const nowMs = Date.now();

type SampleQuery = Pick<OnlineEvaluationReviewSampleQuery, "seed" | "limit" | "version"> &
  Partial<Pick<OnlineEvaluationReviewSampleQuery, "monitorId" | "batchItems">>;

type Seed = {
  evaluatorId: string;
  hoursAgo: number;
  status: "processed" | "error" | "skipped";
  traceId: string;
  passed?: number | null;
  score?: number | null;
  details?: string | null;
  error?: string | null;
  evaluationId?: string;
  updatedLaterMs?: number;
  origin?: string;
  version?: number;
  /** The end of the batch window it was judged in. */
  periodEndMs?: number;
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
    TraceId: seed.traceId,
    Status: seed.status,
    Passed: seed.passed ?? null,
    Score: seed.score ?? null,
    Error: seed.error ?? null,
    Details: seed.details ?? null,
    IsGuardrail: 0,
    ScheduledAt: scheduledAt,
    UpdatedAt: new Date(scheduledAt.getTime() + (seed.updatedLaterMs ?? 0)),
    LastProcessedEventId: `event-${generate("test").toString()}`,
    Origin: seed.origin ?? "online",
    ConversationId: null,
    EvaluatorVersion: seed.version ?? null,
    BatchPeriodEnd: seed.periodEndMs === undefined ? null : new Date(seed.periodEndMs),
  };
}

const MIXED = `mixed-${suffix}`;
const RETRIED = `retried-${suffix}`;

const SEEDS: Seed[] = [
  // Twelve results an hour apart: trace-1 is the newest.
  ...Array.from({ length: 12 }, (_, index) => ({
    evaluatorId: MANY,
    hoursAgo: index + 1,
    status: "processed" as const,
    traceId: `trace-${index + 1}`,
    passed: index % 2 === 0 ? 1 : 0,
    score: index / 10,
  })),
  // One of each: passed, failed, ended with an error, skipped.
  { evaluatorId: MIXED, hoursAgo: 1, status: "processed", traceId: "trace-passed", passed: 1 },
  { evaluatorId: MIXED, hoursAgo: 2, status: "processed", traceId: "trace-failed", passed: 0 },
  { evaluatorId: MIXED, hoursAgo: 3, status: "error", traceId: "trace-error", error: "No answer." },
  { evaluatorId: MIXED, hoursAgo: 4, status: "skipped", traceId: "trace-skipped" },
  // First stored as an error, then judged: it reads once, as judged.
  {
    evaluatorId: REVISED,
    hoursAgo: 2,
    status: "error",
    traceId: "trace-retried",
    error: "The judge model did not answer.",
    evaluationId: RETRIED,
  },
  {
    evaluatorId: REVISED,
    hoursAgo: 2,
    status: "processed",
    traceId: "trace-retried",
    passed: 1,
    details: "The answer was grounded.",
    evaluationId: RETRIED,
    updatedLaterMs: 1_000,
  },
  {
    evaluatorId: REVISED,
    hoursAgo: 1,
    status: "processed",
    traceId: "trace-audit",
    passed: 0,
    origin: "audit",
  },
  // Six results of version 2, and rows a sample of it leaves out.
  ...Array.from({ length: 6 }, (_, index) => ({
    evaluatorId: VERSIONED,
    hoursAgo: index + 1,
    status: "processed" as const,
    evaluationId: `sampled-${index + 1}`,
    traceId: `sampled-${index + 1}`,
    passed: 0,
    version: 2,
  })),
  ...(["skipped", "error"] as const).map((status) => ({
    evaluatorId: VERSIONED,
    hoursAgo: 1,
    status,
    traceId: `not-sampled-${status}`,
    version: 2,
  })),
  {
    evaluatorId: VERSIONED,
    hoursAgo: 1,
    status: "processed",
    traceId: "not-sampled-older",
    passed: 1,
    version: 1,
  },
  { evaluatorId: VERSIONED, hoursAgo: 1, status: "processed", traceId: "unversioned", score: 0.5 },
  // One batch window that judged a trace twice.
  ...["older", "newer"].map((evaluationId, index) => ({
    evaluatorId: JUDGED_TWICE,
    hoursAgo: 3 - index,
    status: "processed" as const,
    evaluationId,
    traceId: "trace-twice",
    passed: index,
    version: 1,
    periodEndMs: nowMs - HOUR_MS,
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

function listLatestResults({
  monitorId,
  editorOn = true,
  failedOnly,
  limit = 10,
}: {
  monitorId: string;
  editorOn?: boolean;
  failedOnly?: boolean;
  limit?: number;
}) {
  const client = queryClient();
  const monitors = [MANY, REVISED, MIXED].map((id) =>
    buildMonitor({ id, projectId: tenantId, createdAt: new Date(nowMs - 30 * DAY_MS) }),
  );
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
    traces: createApiFixture<TraceApi>({
      findTraceHeadlines: async () => [],
    }),
    editorFlag: EvaluationEditorFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => editorOn }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
    }),
  });
  return service.listLatestResults(
    {
      projectId: tenantId,
      monitorId,
      start: nowMs - 2 * DAY_MS,
      end: nowMs + 60_000,
      limit,
      failedOnly,
    },
    { id: "user_1" },
  );
}

describe.skipIf(!clickHouseUrl)("online evaluation latest results on ClickHouse", () => {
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

  /** @scenario "The latest results read newest first, up to the limit" */
  it("reads the 10 newest results, newest first, with their trace, time and verdict", async () => {
    const { results } = await listLatestResults({ monitorId: MANY });

    expect(results.map((result) => result.traceId)).toEqual(
      Array.from({ length: 10 }, (_, index) => `trace-${index + 1}`),
    );
    expect(results[0]).toMatchObject({
      status: "processed",
      passed: true,
      score: 0,
      conversationId: null,
      details: null,
    });
    expect(results[1]?.passed).toBe(false);
    const times = results.map((result) => result.occurredAt);
    expect(times).toEqual(times.toSorted((left, right) => right - left));
    expect(Math.abs((results[0]?.occurredAt ?? 0) - (nowMs - HOUR_MS))).toBeLessThan(1_000);
  });

  /** @scenario "A latest result reads at its latest revision and only from the evaluation's own online runs" */
  it("reads a retried result once, as judged, and leaves the audit run out", async () => {
    const { results } = await listLatestResults({ monitorId: REVISED });

    expect(results).toEqual([
      expect.objectContaining({
        evaluationId: RETRIED,
        traceId: "trace-retried",
        status: "processed",
        passed: true,
        details: "The answer was grounded.",
      }),
    ]);
  });

  /** @scenario "The latest results can list only those that failed" */
  it("reads only what answered fail or ended with an error when asked", async () => {
    const all = await listLatestResults({ monitorId: MIXED });
    const failed = await listLatestResults({ monitorId: MIXED, failedOnly: true });

    expect(all.results).toHaveLength(4);
    expect(failed.results.map((result) => result.traceId)).toEqual(["trace-failed", "trace-error"]);
  });

  /** @scenario "The latest results can list only those that failed" */
  it("filters before the limit, so newer passes never hide an older failure", async () => {
    const { results } = await listLatestResults({ monitorId: MIXED, failedOnly: true, limit: 1 });

    expect(results.map((result) => result.traceId)).toEqual(["trace-failed"]);
  });

  /** @scenario "The latest results can list only those that failed" */
  it("leaves out a result that ended with an error and passed when it was judged again", async () => {
    const { results } = await listLatestResults({ monitorId: REVISED, failedOnly: true });

    expect(results).toEqual([]);
  });

  /** @scenario "The sample reads one version's answered results" */
  it("samples one version's answered results, in an order its seed decides", async () => {
    const client = queryClient();
    const repository = ClickHouseOnlineEvaluationResultsRepository.create({
      resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
      resolveQueryClient: async () => client,
    });
    const sample = ({ seed = "a", limit = 40, version = 2, ...more }: Partial<SampleQuery> = {}) =>
      repository.findReviewSample({
        tenantId,
        monitorId: VERSIONED,
        startMs: nowMs - 30 * DAY_MS,
        endMs: nowMs + 60_000,
        byConversation: false,
        limit,
        version,
        seed,
        ...more,
      });
    const order = (positions: number[]) => positions.map((at) => `sampled-${at}`);

    const all = await sample();
    // cityHash64 of these fixed ids with each seed, read from ClickHouse once.
    expect(all.map(({ traceId }) => traceId)).toEqual(order([4, 6, 5, 3, 2, 1]));
    expect(all[0]).toMatchObject({ passed: false, score: null, label: null });
    expect(await sample({ limit: 3 })).toEqual(all.slice(0, 3));
    const another = await sample({ seed: "b" });
    expect(another.map(({ traceId }) => traceId)).toEqual(order([2, 4, 5, 3, 1, 6]));
    expect(await sample({ version: null })).toEqual([
      expect.objectContaining({ traceId: "unversioned", score: 0.5 }),
    ]);
    const twice = { monitorId: JUDGED_TWICE, version: 1, batchItems: { conversationSpans: [] } };
    expect(await sample(twice)).toEqual([
      expect.objectContaining({ evaluationId: "newer", passed: true }),
    ]);
  });

  /** @scenario "The latest results are refused while the editor is off" */
  it("refuses the read with online_evaluations_editor_not_enabled while the editor is off", async () => {
    await expect(listLatestResults({ monitorId: MANY, editorOn: false })).rejects.toMatchObject({
      code: "online_evaluations_editor_not_enabled",
    });
  });
});
