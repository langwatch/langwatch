/**
 * ADR-217 §4: reads the fence does not expand hide an archived trace too, while spend totals keep
 * its cost. Removal rows are written here directly. Spec: modules/trace/specs/trace-removal.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { beforeAll, describe, expect, it } from "vitest";

import { ClickHouseTraceAttributeSpendRepository } from "../clickhouse.trace-attribute-spend.repository.ts";
import { ClickHouseTraceClusteringSampleRepository } from "../clickhouse.trace-clustering-sample.repository.ts";
import { TraceAgentTrafficClickHouseRepository } from "../trace-agent-traffic.repository.ts";
import { ClickHouseTraceEvaluationRunsRepository } from "../trace-evaluation-runs.repository.ts";
import { ClickHouseTraceExistenceRepository } from "../trace-existence.repository.ts";
import {
  authorizedClickHouseFor,
  traceQueryClientFor,
  traceResolverFor,
} from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const run = nanoid();
const PROJECT = `removal-unfenced-${run}`;
const KEPT = `kept-${run}`;
const ARCHIVED = `archived-${run}`;
const KEY = "langwatch.virtual_key";
const VALUE = `vk-${run}`;
const KEPT_COST = 0.25;
const ARCHIVED_COST = 0.4;
const DAY_MS = 24 * 60 * 60 * 1000;

let NOW: number;
let TODAY: number;
let ch: ClickHouseClient;
let existence: ClickHouseTraceExistenceRepository;
let evaluations: ClickHouseTraceEvaluationRunsRepository;
let clustering: ClickHouseTraceClusteringSampleRepository;
let agents: TraceAgentTrafficClickHouseRepository;
let spend: ClickHouseTraceAttributeSpendRepository;

function summaryRow({ traceId }: { traceId: string }) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: PROJECT,
    TraceId: traceId,
    Version: "v1",
    Attributes: { [KEY]: VALUE },
    OccurredAt: new Date(TODAY),
    CreatedAt: new Date(TODAY),
    UpdatedAt: new Date(TODAY),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: `input-of-${traceId}`,
    ComputedOutput: null,
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: 100,
    TokensPerSecond: null,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    ErrorMessage: null,
    Models: ["gpt-5-mini"],
    TotalCost: traceId === KEPT ? KEPT_COST : ARCHIVED_COST,
    TokensEstimated: false,
    TotalPromptTokenCount: 10,
    TotalCompletionTokenCount: 5,
    OutputFromRootSpan: false,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: false,
    TraceName: traceId,
    RootSpanType: "",
    ContainsAi: true,
    ContainsPrompt: false,
    AnnotationIds: [],
    LastEventOccurredAt: new Date(TODAY),
    TopicId: null,
    SubTopicId: null,
  };
}

function spanRow({ traceId }: { traceId: string }) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: PROJECT,
    TraceId: traceId,
    SpanId: `span-${traceId}`,
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: new Date(TODAY),
    EndTime: new Date(TODAY + 50),
    DurationMs: 50,
    SpanName: "agent",
    SpanKind: 1,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: { "gen_ai.agent.name": `agent-${traceId}` },
    StatusCode: 1,
    StatusMessage: null,
    ScopeName: "test",
    ScopeVersion: null,
    "Events.Timestamp": [] as Date[],
    "Events.Name": [] as string[],
    "Events.Attributes": [] as Record<string, string>[],
    "Links.TraceId": [] as string[],
    "Links.SpanId": [] as string[],
    "Links.Attributes": [] as Record<string, string>[],
    DroppedAttributesCount: 0,
    DroppedEventsCount: 0,
    DroppedLinksCount: 0,
    CreatedAt: new Date(TODAY),
    UpdatedAt: new Date(TODAY),
  };
}

function evaluationRun({ traceId }: { traceId: string }) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: PROJECT,
    EvaluationId: `eval-${traceId}`,
    Version: "v1",
    EvaluatorId: "evaluator-1",
    EvaluatorType: "test/evaluator",
    EvaluatorName: "evaluator",
    TraceId: traceId,
    IsGuardrail: 0,
    Status: "processed",
    Score: 1,
    Passed: 1,
    Label: null,
    Details: null,
    Error: null,
    ErrorDetails: null,
    LastProcessedEventId: `evt-${nanoid()}`,
    ScheduledAt: new Date(TODAY),
    CreatedAt: new Date(TODAY),
    UpdatedAt: new Date(TODAY),
    LastEventOccurredAt: new Date(TODAY),
  };
}

async function insert(table: string, values: Record<string, unknown>[]): Promise<void> {
  await ch.insert({
    table,
    values,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  NOW = Date.now();
  TODAY = NOW - 60 * 60 * 1000;
  const resolveClient = traceResolverFor(ch);
  const queryClient = traceQueryClientFor(ch);
  existence = ClickHouseTraceExistenceRepository.create({ resolveClient, clickhouse: queryClient });
  evaluations = ClickHouseTraceEvaluationRunsRepository.create({
    resolveClient,
    clickhouse: authorizedClickHouseFor(ch),
  });
  clustering = ClickHouseTraceClusteringSampleRepository.create({ resolveClient });
  agents = TraceAgentTrafficClickHouseRepository.create(queryClient);
  spend = ClickHouseTraceAttributeSpendRepository.create(queryClient);

  await insert("trace_summaries", [
    summaryRow({ traceId: KEPT }),
    summaryRow({ traceId: ARCHIVED }),
  ]);
  await insert("stored_spans", [spanRow({ traceId: KEPT }), spanRow({ traceId: ARCHIVED })]);
  await insert("evaluation_runs", [
    evaluationRun({ traceId: KEPT }),
    evaluationRun({ traceId: ARCHIVED }),
  ]);
  await insert("trace_removals", [
    {
      TenantId: PROJECT,
      TraceId: ARCHIVED,
      State: "archived",
      OccurredAt: new Date(TODAY),
      RemovedAt: new Date(NOW - 1000),
      RemovedByUserId: "user-ana",
      EraseAt: new Date(TODAY + 90 * DAY_MS),
      RequestId: "",
      UpdatedAt: new Date(NOW - 1000),
    },
  ]);
}, 120_000);

describe.skipIf(!clickHouseConfigured)(
  "unfenced reads of a project holding an archived trace",
  () => {
    describe("given a trace archived beside a kept one", () => {
      it("answers only the kept trace when asked which traces exist and which project holds one", async () => {
        expect(
          await existence.findExistingTraceIds({ projectId: PROJECT, traceIds: [KEPT, ARCHIVED] }),
        ).toEqual([KEPT]);
        expect(
          await existence.findProjectsHoldingTrace({ projectIds: [PROJECT], traceId: ARCHIVED }),
        ).toEqual([]);
        expect(
          await existence.findProjectsHoldingTrace({ projectIds: [PROJECT], traceId: KEPT }),
        ).toEqual([PROJECT]);
      });

      it("names the project as holding a removed trace and leaves a project without one out", async () => {
        const elsewhere = `removal-unfenced-none-${run}`;

        expect(
          await existence.findProjectsHoldingRemovedTraces({ projectIds: [PROJECT, elsewhere] }),
        ).toEqual([PROJECT]);
      });

      it("reads no evaluation run of the archived trace by trace id", async () => {
        expect(
          await evaluations.findRunsByTraceId({ tenantId: PROJECT, traceId: ARCHIVED }),
        ).toEqual([]);
        expect(
          await evaluations.findRunsByTraceId({ tenantId: PROJECT, traceId: KEPT }),
        ).toHaveLength(1);
        const byTrace = await evaluations.findTraceEvaluations({
          tenantId: PROJECT,
          traceIds: [KEPT, ARCHIVED],
        });
        expect(byTrace[ARCHIVED] ?? []).toEqual([]);
        expect(byTrace[KEPT]).toHaveLength(1);
      });

      it("samples and counts only the kept trace for topic clustering", async () => {
        const window = { windowStartMs: TODAY - DAY_MS };
        const counts = await clustering.countTraces({
          tenantId: PROJECT,
          recentSinceMs: TODAY - DAY_MS,
          ...window,
        });
        const rows = await clustering.findPageRows({ tenantId: PROJECT, ...window });

        expect(counts.total).toBe(1);
        expect(rows.map((row) => row.traceId)).toEqual([KEPT]);
      });

      it("lists only the kept trace's agent among the agents seen", async () => {
        const seen = await agents.findAgentsSeen({
          tenantId: PROJECT,
          sinceMs: TODAY - DAY_MS,
          limit: 10,
        });

        expect(seen.map((agent) => agent.agentName)).toEqual([`agent-${KEPT}`]);
      });

      /** @scenario "Spend totals keep a removed trace's cost but never show the trace" */
      it("keeps its cost in the spend total and leaves it out of the spend detail", async () => {
        const window = { startMs: TODAY - DAY_MS, endMs: NOW + DAY_MS };
        const totals = await spend.findSpendByAttributeValue({
          tenantId: PROJECT,
          attributeKey: KEY,
          values: [VALUE],
          window,
        });
        const detail = await spend.findAttributedTraces({
          tenantIds: [PROJECT],
          attributeKey: KEY,
          values: [VALUE],
          window,
          limit: 20,
        });

        expect(totals.map((row) => [row.value, Number(row.spentUsd), row.requests])).toEqual([
          [VALUE, KEPT_COST + ARCHIVED_COST, 2],
        ]);
        expect(detail.map((row) => row.traceId)).toEqual([KEPT]);
      });
    });
  },
);
