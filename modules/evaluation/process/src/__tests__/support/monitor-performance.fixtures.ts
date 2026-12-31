/**
 * The migrated ClickHouse and the rows the monitor-performance suite seeds.
 * @see specs/analytics/evaluation-pass-rate-consistency.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startEmptyTableCopies,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { generate } from "@langwatch/ksuid";

const DAY_MS = 24 * 60 * 60 * 1000;
const HALF_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * The endpoint name the migrated-schema suites share. The migrations take far
 * longer than the assertions and per-tenant ids already keep the suites' rows
 * apart, so one migrated database serves them all.
 */
const MIGRATED_ENDPOINT_SUITE = "analytics-migrated";

let migrated: { client: ClickHouseClient; url: string } | undefined;

/**
 * Starts (or reuses) the migrated endpoint and returns a client bound to it.
 * `CLICKHOUSE_CLUSTER` is unset for the migration: it switches every engine to
 * its `Replicated` form, which needs a Keeper no test server has.
 */
export async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  if (migrated) return migrated.client;

  const [provisioned] = await startTestClickHouseEndpoints({
    suite: MIGRATED_ENDPOINT_SUITE,
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the schema suite");

  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: {
            buildTime: false,
            sharedUrl: provisioned.url,
            privateEndpoints: [],
          },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });

  migrated = {
    url: provisioned.url,
    client: openClient(provisioned.url),
  };
  return migrated.client;
}

function openClient(url: string): ClickHouseClient {
  return createClient({
    url,
    clickhouse_settings: {
      ...DEFAULT_CLICKHOUSE_SETTINGS,
      date_time_input_format: "best_effort",
    },
  });
}

/**
 * A client on empty copies of `tables`, for a suite that stops merges: files of this lane run at
 * the same time, and stopping them on a shared table cancels the mutations other files wait for.
 */
export async function startOwnTables({
  tables,
}: {
  tables: readonly string[];
}): Promise<{ client: ClickHouseClient; drop: () => Promise<void> }> {
  await startMigratedClickHouse();
  if (!migrated) throw new Error("The migrated ClickHouse has no URL to copy tables from");
  const copies = await startEmptyTableCopies({
    url: migrated.url,
    suite: "evaluation-own",
    tables,
  });
  const client = openClient(copies.url);
  return {
    client,
    drop: async () => {
      await client.close();
      await copies.drop();
    },
  };
}

/** Deletes one tenant's seeded rows from the shared migrated database. */
export async function deleteSeededTenantRows({
  client,
  tenantId,
}: {
  client: ClickHouseClient;
  tenantId: string;
}): Promise<void> {
  for (const table of ["trace_summaries", "evaluation_runs"]) {
    await client.command({
      query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
    });
  }
}

export interface SeededEvaluation {
  traceId: string;
  /** When the trace occurred; omitted to leave the run without a trace. */
  traceOccurredAtMs?: number;
  scheduledAtMs: number;
  evaluatorId: string;
  score: number | null;
  passed: number | null;
  /** The category a classifying evaluator decided on, if it decided one. */
  label?: string | null;
  status?: string;
  evaluationId?: string;
  updatedAtMs?: number;
  /** Why the run happened (online, backfill, audit, evaluate); NULL predates the column. */
  origin?: string | null;
  isGuardrail?: boolean;
  /** The conversation a thread-level run judged. */
  conversationId?: string | null;
}

const traceSummaryRow = ({
  tenantId,
  traceId,
  occurredAtMs,
}: {
  tenantId: string;
  traceId: string;
  occurredAtMs: number;
}) => {
  const occurredAt = new Date(occurredAtMs);
  return {
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: {},
    OccurredAt: occurredAt,
    CreatedAt: occurredAt,
    UpdatedAt: occurredAt,
    ComputedIOSchemaVersion: "",
    ComputedInput: "in",
    ComputedOutput: "out",
    TimeToFirstTokenMs: 50,
    TimeToLastTokenMs: 200,
    TotalDurationMs: 200,
    TokensPerSecond: 100,
    SpanCount: 1,
    ContainsErrorStatus: 0,
    ContainsOKStatus: 1,
    ErrorMessage: null,
    Models: ["gpt-5-mini"],
    TotalCost: 0.01,
    TokensEstimated: false,
    TotalPromptTokenCount: 100,
    TotalCompletionTokenCount: 50,
    OutputFromRootSpan: 0,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: 0,
    TopicId: null,
    SubTopicId: null,
    HasAnnotation: null,
  };
};

const evaluationRunRow = ({
  tenantId,
  seed: {
    traceId,
    scheduledAtMs,
    evaluatorId,
    score,
    passed,
    label = null,
    status = "processed",
    evaluationId = `eval-${generate("test").toString()}`,
    updatedAtMs = scheduledAtMs,
    origin = null,
    isGuardrail = false,
    conversationId = null,
  },
}: {
  tenantId: string;
  seed: SeededEvaluation;
}) => ({
  ProjectionId: `projection-${generate("test").toString()}`,
  TenantId: tenantId,
  EvaluationId: evaluationId,
  Version: "1",
  EvaluatorId: evaluatorId,
  EvaluatorType: "langevals/test",
  TraceId: traceId,
  Status: status,
  Score: score,
  Passed: passed,
  Label: label,
  Origin: origin,
  IsGuardrail: isGuardrail ? 1 : 0,
  ConversationId: conversationId,
  ScheduledAt: new Date(scheduledAtMs),
  UpdatedAt: new Date(updatedAtMs),
  LastProcessedEventId: `event-${generate("test").toString()}`,
});

/**
 * Uneven daily volumes, a corrected revision, a run scheduled in the current
 * window for a previous-window trace, a non-processed run, a run without a
 * trace, and a trace outside the whole window.
 */
export const buildSeedMatrix = ({
  tenantId,
  scoreEvaluatorId,
  guardrailEvaluatorId,
  currentStartMs,
  previousStartMs,
}: {
  tenantId: string;
  scoreEvaluatorId: string;
  guardrailEvaluatorId: string;
  currentStartMs: number;
  previousStartMs: number;
}): SeededEvaluation[] => {
  const correctedEvaluationId = `corrected-${generate("test").toString()}`;
  const correctedTraceId = `${tenantId}-trace-corrected`;
  const day1Ms = currentStartMs + DAY_MS + HALF_DAY_MS;
  const day2Ms = currentStartMs + 2 * DAY_MS + HALF_DAY_MS;
  const day3Ms = currentStartMs + 3 * DAY_MS + HALF_DAY_MS;

  return [
    // Day 1 carries uneven scores so the daily average differs from the
    // run-weighted period average.
    {
      traceId: `${tenantId}-trace-1`,
      traceOccurredAtMs: day1Ms,
      scheduledAtMs: day1Ms + 60_000,
      evaluatorId: scoreEvaluatorId,
      score: 0.2,
      passed: 0,
    },
    {
      traceId: `${tenantId}-trace-2`,
      traceOccurredAtMs: day1Ms,
      scheduledAtMs: day1Ms + 120_000,
      evaluatorId: scoreEvaluatorId,
      score: 0.8,
      passed: 1,
    },
    {
      traceId: `${tenantId}-trace-3`,
      traceOccurredAtMs: day2Ms,
      scheduledAtMs: day2Ms + 60_000,
      evaluatorId: scoreEvaluatorId,
      score: 1,
      passed: 1,
    },
    // A corrected evaluation: only the latest revision may count.
    {
      traceId: correctedTraceId,
      traceOccurredAtMs: day3Ms,
      scheduledAtMs: day3Ms + 60_000,
      evaluatorId: scoreEvaluatorId,
      score: 0.1,
      passed: 0,
      evaluationId: correctedEvaluationId,
    },
    {
      traceId: correctedTraceId,
      scheduledAtMs: day3Ms + 60_000,
      evaluatorId: scoreEvaluatorId,
      score: 0.9,
      passed: 1,
      evaluationId: correctedEvaluationId,
      updatedAtMs: day3Ms + 61_000,
    },
    // Previous-period run.
    {
      traceId: `${tenantId}-trace-previous`,
      traceOccurredAtMs: currentStartMs - 2 * DAY_MS,
      scheduledAtMs: currentStartMs - 2 * DAY_MS + 60_000,
      evaluatorId: scoreEvaluatorId,
      score: 0.4,
      passed: 0,
    },
    // The trace occurred in the previous period but the evaluation only ran
    // during the current one: both surfaces count it in the previous period
    // because a run belongs to the day its trace occurred.
    {
      traceId: `${tenantId}-trace-late-eval`,
      traceOccurredAtMs: currentStartMs - DAY_MS,
      scheduledAtMs: currentStartMs + 4 * DAY_MS,
      evaluatorId: scoreEvaluatorId,
      score: 0.6,
      passed: 1,
    },
    // Non-processed run: excluded everywhere.
    {
      traceId: `${tenantId}-trace-error`,
      traceOccurredAtMs: day2Ms,
      scheduledAtMs: day2Ms + 90_000,
      evaluatorId: scoreEvaluatorId,
      score: null,
      passed: null,
      status: "error",
    },
    // Run without any trace summary: excluded everywhere.
    {
      traceId: `${tenantId}-trace-missing`,
      scheduledAtMs: day2Ms + 100_000,
      evaluatorId: scoreEvaluatorId,
      score: 0,
      passed: 0,
    },
    // Trace outside the whole comparison window: excluded everywhere even
    // though the evaluation was scheduled inside the current period.
    {
      traceId: `${tenantId}-trace-out-of-window`,
      traceOccurredAtMs: previousStartMs - DAY_MS,
      scheduledAtMs: currentStartMs + DAY_MS,
      evaluatorId: scoreEvaluatorId,
      score: 0.05,
      passed: 0,
    },
    // Guardrail runs.
    {
      traceId: `${tenantId}-trace-guard-1`,
      traceOccurredAtMs: day1Ms,
      scheduledAtMs: day1Ms + 60_000,
      evaluatorId: guardrailEvaluatorId,
      score: null,
      passed: 1,
    },
    {
      traceId: `${tenantId}-trace-guard-2`,
      traceOccurredAtMs: day1Ms,
      scheduledAtMs: day1Ms + 120_000,
      evaluatorId: guardrailEvaluatorId,
      score: null,
      passed: 0,
    },
    {
      traceId: `${tenantId}-trace-guard-previous`,
      traceOccurredAtMs: currentStartMs - 3 * DAY_MS,
      scheduledAtMs: currentStartMs - 3 * DAY_MS + 60_000,
      evaluatorId: guardrailEvaluatorId,
      score: null,
      passed: 1,
    },
    {
      traceId: `${tenantId}-trace-guard-error`,
      traceOccurredAtMs: day2Ms,
      scheduledAtMs: day2Ms + 60_000,
      evaluatorId: guardrailEvaluatorId,
      score: null,
      passed: null,
      status: "error",
    },
  ];
};

export const seedMonitorPerformance = async ({
  client,
  tenantId,
  seeded,
}: {
  client: ClickHouseClient;
  tenantId: string;
  seeded: SeededEvaluation[];
}) => {
  const traceRows = seeded
    .filter((evaluation) => evaluation.traceOccurredAtMs !== undefined)
    .map((evaluation) =>
      traceSummaryRow({
        tenantId,
        traceId: evaluation.traceId,
        occurredAtMs: evaluation.traceOccurredAtMs!,
      }),
    );
  const evaluationRows = seeded.map((seed) => evaluationRunRow({ tenantId, seed }));

  await client.insert({
    table: "trace_summaries",
    values: traceRows,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
  await client.insert({
    table: "evaluation_runs",
    values: evaluationRows,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
};
