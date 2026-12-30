/**
 * ADR-217 §4: the fence hides a trace whose latest removal is not a restore from the list,
 * summary, span, evaluation and analytics reads. Removal rows are written here directly.
 * Spec: modules/trace/specs/trace-removal.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { type AuthorizedClickHouse, tenantScope } from "@langwatch/clickhouse-client";
import { nanoid } from "nanoid";
import { beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceAnalyticsRow } from "../../../eventing/trace-derived.projection.ts";
import { SpanStorageClickHouseRepository } from "../span-storage.repository.ts";
import { ClickHouseTraceEvaluationRunsRepository } from "../trace-evaluation-runs.repository.ts";
import { TraceListClickHouseRepository } from "../trace-list.repository.ts";
import { TraceAnalyticsClickHouseRepository } from "../trace-metrics-analytics.repository.ts";
import { TraceSummaryClickHouseRepository } from "../trace-summary.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const clickHouseConfigured = testClickHouseConfigured();

const run = nanoid();
const PROJECT = `removal-reads-${run}`;
const KEPT = `kept-${run}`;
const ARCHIVED = `archived-${run}`;
const RESTORED = `restored-${run}`;
const DELETED = `deleted-${run}`;
/** A trace that arrived after its user's erasure, under the same user ID. */
const LATER = `later-${run}`;
const USER_ID = "cust_8812";
const TRACES = [KEPT, ARCHIVED, RESTORED, DELETED, LATER] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
let NOW: number;
let TODAY: number;

let ch: ClickHouseClient;
let clickhouse: AuthorizedClickHouse;
let list: TraceListClickHouseRepository;
let summaries: TraceSummaryClickHouseRepository;
let spans: SpanStorageClickHouseRepository;
let evaluations: ClickHouseTraceEvaluationRunsRepository;
let analytics: TraceAnalyticsClickHouseRepository;

function removalRow({
  traceId,
  state,
  updatedAt,
}: {
  traceId: string;
  state: "archived" | "restored" | "deleted";
  updatedAt: number;
}) {
  return {
    TenantId: PROJECT,
    TraceId: traceId,
    State: state,
    OccurredAt: new Date(TODAY),
    RemovedAt: new Date(updatedAt),
    RemovedByUserId: "user-ana",
    EraseAt: state === "archived" ? new Date(TODAY + 90 * DAY_MS) : null,
    RequestId: state === "deleted" ? `request-${run}` : "",
    UpdatedAt: new Date(updatedAt),
  };
}

function summaryRow({ traceId }: { traceId: string }) {
  const userId = traceId === DELETED || traceId === LATER ? USER_ID : "someone-else";
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: PROJECT,
    TraceId: traceId,
    Version: "v1",
    Attributes: { "langwatch.user_id": userId },
    OccurredAt: new Date(TODAY),
    CreatedAt: new Date(TODAY),
    UpdatedAt: new Date(TODAY),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: `input-of-${traceId}`,
    ComputedOutput: `output-of-${traceId}`,
    TimeToFirstTokenMs: null,
    TimeToLastTokenMs: null,
    TotalDurationMs: 100,
    TokensPerSecond: null,
    SpanCount: 1,
    ContainsErrorStatus: false,
    ContainsOKStatus: true,
    ErrorMessage: null,
    Models: [],
    TotalCost: null,
    TokensEstimated: false,
    TotalPromptTokenCount: null,
    TotalCompletionTokenCount: null,
    OutputFromRootSpan: false,
    OutputSpanEndTimeMs: 0,
    BlockedByGuardrail: false,
    TraceName: `trace-${traceId}`,
    RootSpanType: "",
    ContainsAi: false,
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
    SpanName: `span-${traceId}`,
    SpanKind: 1,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: {},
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

function evaluationRun({ traceId }: { traceId: string | null }) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: PROJECT,
    EvaluationId: `eval-${traceId ?? `none-${run}`}`,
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

function analyticsRow({ traceId }: { traceId: string }): TraceAnalyticsRow {
  return {
    tenantId: PROJECT,
    traceId,
    version: "2026-06-20",
    hasSignal: true,
    occurredAtMs: TODAY,
    createdAtMs: TODAY,
    updatedAtMs: TODAY,
    traceName: `trace-${traceId}`,
    topicId: null,
    subTopicId: null,
    userId: null,
    conversationId: null,
    customerId: null,
    origin: "sdk",
    models: [],
    labels: [],
    totalCost: 0.1,
    nonBilledCost: null,
    unpricedSpanCount: 0,
    unpricedModels: [],
    totalDurationMs: 100,
    timeToFirstTokenMs: null,
    tokensPerSecond: null,
    promptTokens: 10,
    completionTokens: 5,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    hasError: false,
    hasAnnotation: null,
    attributes: {},
    spanCount: 1,
    annotationIds: [],
    rootSpanStartTimeMs: TODAY,
    traceNameFromFallback: false,
    rootMetadataFromFallback: false,
    traceNameUserOverridden: false,
    lastEventOccurredAt: TODAY,
    earliestSpanStartMs: TODAY,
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

const proof = () => ownProof({ projectId: PROJECT, now: NOW });

async function listedTraceIds(): Promise<string[]> {
  const page = await list.listAll({
    authorization: proof(),
    timeRange: { from: TODAY - DAY_MS, to: NOW + DAY_MS },
    sort: { column: "OccurredAt", direction: "desc" },
    limit: 100,
    offset: 0,
  });
  return page.rows.map((row) => row.traceId).toSorted();
}

/** Every read a trace page makes, each answering whether it still sees `traceId`. */
async function readsOf(traceId: string) {
  const authorization = proof();
  const window = { fromMs: TODAY - DAY_MS, toMs: TODAY + DAY_MS };
  const summary = await summaries.findByTraceId({ authorization, traceId, occurredAtMs: TODAY });
  const spanRows = await spans.findSpansByTraceId({ authorization, traceId, occurredAtMs: TODAY });
  const evaluationRows = await evaluations.findSummariesByTraceIds({
    authorization,
    traceIds: [traceId],
    since: TODAY - DAY_MS,
  });
  const analyticsRowRead = await analytics.findByTraceId({ authorization, traceId, window });
  return {
    summary: summary !== null,
    spans: spanRows.length,
    evaluations: evaluationRows.length,
    analytics: analyticsRowRead !== null,
  };
}

beforeAll(async () => {
  if (!clickHouseConfigured) return;
  ch = await startMigratedTraceClickHouse();
  NOW = Date.now();
  TODAY = NOW - 60 * 60 * 1000;
  const resolveClient = async () => ch;
  clickhouse = authorizedClickHouseFor(ch);
  list = TraceListClickHouseRepository.create({ clickhouse });
  summaries = TraceSummaryClickHouseRepository.create({ resolveClient, clickhouse });
  spans = SpanStorageClickHouseRepository.create({ resolveClient, clickhouse });
  evaluations = ClickHouseTraceEvaluationRunsRepository.create({ resolveClient, clickhouse });
  analytics = TraceAnalyticsClickHouseRepository.create({ resolveClient, clickhouse });

  await insert(
    "trace_summaries",
    TRACES.map((traceId) => summaryRow({ traceId })),
  );
  await insert(
    "stored_spans",
    TRACES.map((traceId) => spanRow({ traceId })),
  );
  await insert("evaluation_runs", [
    ...TRACES.map((traceId) => evaluationRun({ traceId })),
    evaluationRun({ traceId: null }),
  ]);
  await analytics.upsertBatch(
    TRACES.map((traceId) => ({
      row: analyticsRow({ traceId }),
      retentionDays: 30,
      appliedEventIds: [],
    })),
  );
  await insert("trace_removals", [
    removalRow({ traceId: ARCHIVED, state: "archived", updatedAt: NOW - 3000 }),
    removalRow({ traceId: RESTORED, state: "archived", updatedAt: NOW - 3000 }),
    removalRow({ traceId: RESTORED, state: "restored", updatedAt: NOW - 2000 }),
    removalRow({ traceId: DELETED, state: "archived", updatedAt: NOW - 3000 }),
    removalRow({ traceId: DELETED, state: "deleted", updatedAt: NOW - 1000 }),
  ]);
}, 120_000);

describe.skipIf(!clickHouseConfigured)("reads of a project holding removed traces", () => {
  describe("given a trace archived in the project", () => {
    /** @scenario "An archived trace leaves the traces table at once" */
    it("leaves it out of the traces table and keeps the others", async () => {
      const listed = await listedTraceIds();

      expect(listed).not.toContain(ARCHIVED);
      expect(listed).toContain(KEPT);
    });

    /** @scenario "An archived trace leaves the traces table at once" */
    it("no longer reads its summary, spans, evaluations or analytics row", async () => {
      expect(await readsOf(ARCHIVED)).toEqual({
        summary: false,
        spans: 0,
        evaluations: 0,
        analytics: false,
      });
      expect(await readsOf(KEPT)).toEqual({
        summary: true,
        spans: 1,
        evaluations: 1,
        analytics: true,
      });
    });

    it("still reads an evaluation that belongs to no trace", async () => {
      const rows = await clickhouse
        .as(proof(), { reads: "traces" })
        .query<{ EvaluationId: string }>({
          query: `SELECT DISTINCT EvaluationId FROM evaluation_runs WHERE ${tenantScope("ScheduledAt")}`,
          format: "JSONEachRow",
        })
        .then((result) => result.json());

      const ids = rows.map((row) => row.EvaluationId);
      expect(ids).toContain(`eval-none-${run}`);
      expect(ids).toContain(`eval-${KEPT}`);
      expect(ids).not.toContain(`eval-${ARCHIVED}`);
    });
  });

  describe("given a trace archived and then restored", () => {
    /** @scenario "Restoring an archived trace puts it back everywhere" */
    it("lists it again and reads its spans and evaluations again", async () => {
      expect(await listedTraceIds()).toContain(RESTORED);
      expect(await readsOf(RESTORED)).toEqual({
        summary: true,
        spans: 1,
        evaluations: 1,
        analytics: true,
      });
    });
  });

  describe("given a trace deleted forever after an archive", () => {
    it("hides it under its latest state", async () => {
      expect(await listedTraceIds()).not.toContain(DELETED);
      expect((await readsOf(DELETED)).spans).toBe(0);
    });
  });

  describe("given a trace that arrived after its user's traces were erased", () => {
    /** @scenario "Traces that arrive later with the same user ID are kept" */
    it("lists the later trace under the same user ID", async () => {
      const listed = await listedTraceIds();

      expect(listed).toContain(LATER);
      expect(listed).not.toContain(DELETED);
    });
  });
});
