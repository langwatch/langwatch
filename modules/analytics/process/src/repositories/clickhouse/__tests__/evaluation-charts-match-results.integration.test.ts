import { randomUUID } from "node:crypto";

/**
 * Evaluation charts count what the results lists count: a monitor's own online results, and a
 * bucket per result state when grouped by verdict or label.
 * @see modules/analytics/specs/evaluation-charts-match-results.feature
 * @integration
 * @vitest-environment node
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  buildSeriesName,
  type AnalyticsSeries,
  type AnalyticsTimeseriesInput,
  type AnalyticsTimeseriesResult,
} from "@langwatch/analytics-contract";
import { fromDate } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/migrated-clickhouse.harness.ts";
import { analyticsProof } from "../../__tests__/analytics-proof.fixture.ts";
import { ClickHouseAnalyticsRepository } from "../clickhouse.analytics.repository.ts";
import { clickHouseQueryClientOver } from "./support/clickhouse-query-client.support.ts";

const tenantId = `test-eval-charts-${randomUUID()}`;
const SEEDED_TABLES = ["trace_summaries", "evaluation_runs"] as const;

const MONITOR_ID = `${tenantId}-monitor`;
const SCORER_ID = `${tenantId}-scorer`;
const LABELLER_ID = `${tenantId}-labeller`;
const THREAD_MONITOR_ID = `${tenantId}-thread-monitor`;
const THREAD_ERRORED_ID = `${tenantId}-thread-errored`;
const DAY = "2026-07-14";

let client: ClickHouseClient;
let repository: ClickHouseAnalyticsRepository;

type Seeded = {
  evaluatorId: string;
  status: string;
  passed?: number | null;
  label?: string | null;
  origin?: string | null;
  isGuardrail?: number;
  conversationId?: string;
  /** Minutes after noon the run was scheduled; a later run is a conversation's latest. */
  minute?: number;
};

function traceSummaryRow(traceId: string): Record<string, unknown> {
  const occurredAt = new Date(`${DAY}T12:00:00.000Z`);
  return {
    ProjectionId: `proj-${randomUUID()}`,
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
    TotalDurationMs: 200,
    SpanCount: 1,
    ContainsErrorStatus: 0,
    ContainsOKStatus: 1,
    Models: ["gpt-5-mini"],
    TotalCost: 0.01,
    TokensEstimated: false,
    TotalPromptTokenCount: 100,
    TotalCompletionTokenCount: 50,
    OutputFromRootSpan: 0,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: 0,
  };
}

function evaluationRunRow(traceId: string, seeded: Seeded): Record<string, unknown> {
  const at = new Date(
    Date.parse(`${DAY}T12:00:00.000Z`) + (seeded.minute ?? 0) * 60_000,
  ).toISOString();
  return {
    ProjectionId: `proj-${randomUUID()}`,
    TenantId: tenantId,
    EvaluationId: `eval-${randomUUID()}`,
    Version: "1",
    EvaluatorId: seeded.evaluatorId,
    EvaluatorType: "langevals/llm_boolean",
    TraceId: traceId,
    Status: seeded.status,
    Score: null,
    Passed: seeded.passed ?? null,
    Label: seeded.label ?? null,
    IsGuardrail: seeded.isGuardrail ?? 0,
    Origin: seeded.origin ?? null,
    ConversationId: seeded.conversationId ?? null,
    LastProcessedEventId: `evt-${randomUUID()}`,
    ScheduledAt: at,
    UpdatedAt: at,
  };
}

const SEEDED: Seeded[] = [
  { evaluatorId: MONITOR_ID, status: "processed", passed: 1, origin: "online" },
  { evaluatorId: MONITOR_ID, status: "processed", passed: 1, origin: "online" },
  { evaluatorId: MONITOR_ID, status: "processed", passed: 0, origin: "online" },
  { evaluatorId: MONITOR_ID, status: "error", origin: "online" },
  { evaluatorId: MONITOR_ID, status: "processed", passed: 0, origin: "evaluate", isGuardrail: 1 },
  { evaluatorId: SCORER_ID, status: "processed" },
  { evaluatorId: SCORER_ID, status: "error" },
  { evaluatorId: SCORER_ID, status: "in_progress" },
  { evaluatorId: SCORER_ID, status: "skipped" },
  { evaluatorId: LABELLER_ID, status: "processed", label: "positive" },
  { evaluatorId: LABELLER_ID, status: "processed", label: "" },
  ...[0, 0, 1].map((passed, minute) => ({
    evaluatorId: THREAD_MONITOR_ID,
    status: "processed",
    passed,
    origin: "online",
    conversationId: "conversation-1",
    minute,
  })),
  {
    evaluatorId: THREAD_ERRORED_ID,
    status: "processed",
    passed: 1,
    origin: "online",
    conversationId: "conversation-2",
    minute: 0,
  },
  {
    evaluatorId: THREAD_ERRORED_ID,
    status: "error",
    origin: "online",
    conversationId: "conversation-2",
    minute: 1,
  },
];

function read(
  input: Partial<AnalyticsTimeseriesInput> & { series: AnalyticsSeries[] },
): Promise<AnalyticsTimeseriesResult> {
  return repository.runTimeseries(timeseriesQuery(input));
}

/** One full-week read of the seeded day, as the analytics service asks it. */
function timeseriesQuery(
  input: Partial<AnalyticsTimeseriesInput> & { series: AnalyticsSeries[] },
): Parameters<ClickHouseAnalyticsRepository["runTimeseries"]>[0] {
  return {
    table: "trace_summaries",
    authorization: analyticsProof({ projectId: tenantId }),
    input: {
      projectId: tenantId,
      startDate: new Date("2026-07-10T00:00:00.000Z").getTime(),
      endDate: new Date("2026-07-17T00:00:00.000Z").getTime(),
      filters: {},
      timeScale: "full",
      timeZone: "UTC",
      ...input,
    },
    startDate: fromDate(new Date("2026-07-10T00:00:00.000Z")),
    endDate: fromDate(new Date("2026-07-17T00:00:00.000Z")),
    previousPeriodStartDate: fromDate(new Date("2026-07-03T00:00:00.000Z")),
    adjustedTimeScale: "full",
    maxResultRows: undefined,
  };
}

/** Each group's value of the one series, from the single "full" bucket. */
function groupsOf(
  result: AnalyticsTimeseriesResult,
  groupBy: string,
  series: AnalyticsSeries,
): Record<string, number> {
  const groups = (result.currentPeriod[0]?.[groupBy] ?? {}) as Record<
    string,
    Record<string, number>
  >;
  const name = buildSeriesName(series, 0);
  return Object.fromEntries(
    Object.entries(groups)
      .map(([key, values]) => [key, values[name] ?? 0] as const)
      .filter(([, value]) => value > 0),
  );
}

beforeAll(async () => {
  client = (await startMigratedClickHouse()).client;
  repository = ClickHouseAnalyticsRepository.create({
    clickhouse: clickHouseQueryClientOver(client),
  });
  await deleteMigratedTenantRows({ client, tenantId, tables: SEEDED_TABLES });
  const settings = { async_insert: 0, wait_for_async_insert: 0 } as const;
  await client.insert({
    table: "trace_summaries",
    values: SEEDED.map((_, index) => traceSummaryRow(`${tenantId}-trace-${index}`)),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  await client.insert({
    table: "evaluation_runs",
    values: SEEDED.map((seeded, index) => evaluationRunRow(`${tenantId}-trace-${index}`, seeded)),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
}, 300_000);

afterAll(async () => {
  await deleteMigratedTenantRows({ client, tenantId, tables: SEEDED_TABLES });
});

describe("given a monitor with online results, an error and a guardrail call under its id", () => {
  const count: AnalyticsSeries = {
    metric: "evaluations.evaluation_runs",
    aggregation: "cardinality",
    key: MONITOR_ID,
  };
  const passRate: AnalyticsSeries = {
    metric: "evaluations.evaluation_pass_rate",
    aggregation: "avg",
    key: MONITOR_ID,
  };

  describe("when its online results are read", () => {
    /** @scenario "A monitor's charts count only its online evaluation's processed results" */
    it("counts 3 results at a 2/3 pass rate, as the results list does", async () => {
      const result = await read({ series: [count, passRate], onlineResultsOnly: true });

      const bucket = result.currentPeriod[0];
      expect(bucket?.[buildSeriesName(count, 0)]).toBe(3);
      expect(bucket?.[buildSeriesName(passRate, 1)]).toBeCloseTo(2 / 3, 5);
    });

    /** @scenario "A monitor's charts count only its online evaluation's processed results" */
    it("groups them into 2 passed and 1 failed, with no errored bucket", async () => {
      const result = await read({
        series: [count],
        groupBy: "evaluations.evaluation_passed",
        groupByKey: MONITOR_ID,
        onlineResultsOnly: true,
      });

      expect(groupsOf(result, "evaluations.evaluation_passed", count)).toEqual({
        passed: 2,
        failed: 1,
      });
    });
  });
});

describe("given a conversation-level monitor that judged one conversation 3 times: failed, failed, passed", () => {
  const count: AnalyticsSeries = {
    metric: "evaluations.evaluation_runs",
    aggregation: "cardinality",
    key: THREAD_MONITOR_ID,
  };
  const passRate: AnalyticsSeries = {
    metric: "evaluations.evaluation_pass_rate",
    aggregation: "avg",
    key: THREAD_MONITOR_ID,
  };

  describe("when its latest result per conversation is read", () => {
    /** @scenario "A conversation-level monitor's charts count each conversation once, by its latest result" */
    it("counts 1 result at a 100% pass rate, as the results list does", async () => {
      const result = await read({
        series: [count, passRate],
        onlineResultsOnly: true,
        latestPerConversation: true,
      });

      const bucket = result.currentPeriod[0];
      expect(bucket?.[buildSeriesName(count, 0)]).toBe(1);
      expect(bucket?.[buildSeriesName(passRate, 1)]).toBe(1);
    });

    /** @scenario "A conversation-level monitor's charts count each conversation once, by its latest result" */
    it("groups it into 1 passed and no failed", async () => {
      const result = await read({
        series: [count],
        groupBy: "evaluations.evaluation_passed",
        groupByKey: THREAD_MONITOR_ID,
        onlineResultsOnly: true,
        latestPerConversation: true,
      });

      expect(groupsOf(result, "evaluations.evaluation_passed", count)).toEqual({ passed: 1 });
    });

    /** @scenario "A conversation-level monitor's charts count each conversation once, by its latest result" */
    it("counts 1 result over the daily trend", async () => {
      const result = await read({
        series: [count],
        onlineResultsOnly: true,
        latestPerConversation: true,
        timeScale: 60 * 24,
      });

      const total = result.currentPeriod.reduce(
        (sum, bucket) => sum + Number(bucket[buildSeriesName(count, 0)] ?? 0),
        0,
      );
      expect(total).toBe(1);
    });
  });

  describe("when its results are read without asking for the latest per conversation", () => {
    /** @scenario "Trace-level monitors and custom charts still count every result" */
    it("counts all 3 results at a 1/3 pass rate", async () => {
      const result = await read({ series: [count, passRate], onlineResultsOnly: true });

      const bucket = result.currentPeriod[0];
      expect(bucket?.[buildSeriesName(count, 0)]).toBe(3);
      expect(bucket?.[buildSeriesName(passRate, 1)]).toBeCloseTo(1 / 3, 5);
    });
  });
});

describe("given a target without ConversationId whose column list cannot be read", () => {
  const count: AnalyticsSeries = {
    metric: "evaluations.evaluation_runs",
    aggregation: "cardinality",
    key: THREAD_MONITOR_ID,
  };

  describe("when a conversation-level monitor's chart is read", () => {
    /** @scenario "A conversation-level chart still loads on a target without ConversationId" */
    it("retries without ConversationId and counts every online result", async () => {
      const statements: string[] = [];
      const blind = ClickHouseAnalyticsRepository.create({
        clickhouse: clickHouseQueryClientOver({
          query: async (params) => {
            if (params.query.includes("system.columns")) throw new Error("ClickHouse unreachable");
            statements.push(params.query);
            if (/\bConversationId\b/.test(params.query)) {
              throw new Error("Code: 47. Unknown expression identifier `ConversationId` in scope");
            }
            return client.query(params);
          },
          insert: (params) => client.insert(params),
          command: (params) => client.command(params),
        }),
      });

      const result = await blind.runTimeseries(
        timeseriesQuery({ series: [count], onlineResultsOnly: true, latestPerConversation: true }),
      );

      expect(statements).toHaveLength(2);
      expect(statements[1]).not.toMatch(/\bConversationId\b/);
      expect(result.currentPeriod[0]?.[buildSeriesName(count, 0)]).toBe(3);
    });
  });
});

describe("given a conversation-level monitor whose latest run of a conversation errored after a pass", () => {
  const count: AnalyticsSeries = {
    metric: "evaluations.evaluation_runs",
    aggregation: "cardinality",
    key: THREAD_ERRORED_ID,
  };

  describe("when its verdicts are read for its latest result per conversation", () => {
    /** @scenario "A conversation whose latest result errored counts no verdict" */
    it("counts neither passed nor failed", async () => {
      const result = await read({
        series: [count],
        groupBy: "evaluations.evaluation_passed",
        groupByKey: THREAD_ERRORED_ID,
        onlineResultsOnly: true,
        latestPerConversation: true,
      });

      expect(groupsOf(result, "evaluations.evaluation_passed", count)).toEqual({});
    });
  });
});

describe("given a target without Origin whose column list cannot be read", () => {
  const count: AnalyticsSeries = {
    metric: "evaluations.evaluation_runs",
    aggregation: "cardinality",
    key: MONITOR_ID,
  };

  describe("when a monitor's online results are read", () => {
    /** @scenario "An online evaluation's chart still loads when the column list cannot be read" */
    it("retries without Origin and counts by the guardrail flag", async () => {
      const statements: string[] = [];
      const blind = ClickHouseAnalyticsRepository.create({
        clickhouse: clickHouseQueryClientOver({
          query: async (params) => {
            if (params.query.includes("system.columns")) throw new Error("ClickHouse unreachable");
            statements.push(params.query);
            if (/\.Origin\b/.test(params.query)) {
              throw new Error("Code: 47. Unknown expression identifier `er.Origin` in scope");
            }
            return client.query(params);
          },
          insert: (params) => client.insert(params),
          command: (params) => client.command(params),
        }),
      });

      const result = await blind.runTimeseries(
        timeseriesQuery({ series: [count], onlineResultsOnly: true }),
      );

      expect(statements).toHaveLength(2);
      expect(statements[1]).not.toMatch(/\.Origin\b/);
      expect(result.currentPeriod[0]?.[buildSeriesName(count, 0)]).toBe(3);
    });
  });
});

describe("given an evaluator with a score-only, an errored, a processing and a skipped result", () => {
  const count: AnalyticsSeries = {
    metric: "evaluations.evaluation_runs",
    aggregation: "cardinality",
    key: SCORER_ID,
  };

  describe("when its results are counted grouped by verdict", () => {
    /** @scenario "Grouping one evaluator by verdict keeps errored, processing and skipped results apart" */
    it("gives each state its own bucket", async () => {
      const result = await read({
        series: [count],
        groupBy: "evaluations.evaluation_passed",
        groupByKey: SCORER_ID,
      });

      expect(groupsOf(result, "evaluations.evaluation_passed", count)).toEqual({
        unknown: 1,
        error: 1,
        processing: 1,
        skipped: 1,
      });
    });
  });
});

describe("given a category evaluator with a labelled and an empty-labelled result", () => {
  const traces: AnalyticsSeries = { metric: "metadata.trace_id", aggregation: "cardinality" };

  describe("when its traces are counted grouped by label", () => {
    /** @scenario "A processed result with an empty label is counted under no label" */
    it("counts the empty label in the no label bucket", async () => {
      const result = await read({
        series: [traces],
        groupBy: "evaluations.evaluation_label",
        groupByKey: LABELLER_ID,
      });

      expect(groupsOf(result, "evaluations.evaluation_label", traces)).toEqual({
        positive: 1,
        unknown: 1,
      });
    });
  });

  describe("when every evaluator's traces are counted grouped by label, with no evaluator picked", () => {
    /** @scenario "An empty label is counted under no label on a chart that picks no evaluator" */
    it("counts the empty label, and every result without a label, in the no label bucket", async () => {
      const result = await read({ series: [traces], groupBy: "evaluations.evaluation_label" });

      expect(groupsOf(result, "evaluations.evaluation_label", traces)).toEqual({
        positive: 1,
        unknown: SEEDED.length - 1,
      });
    });
  });
});
