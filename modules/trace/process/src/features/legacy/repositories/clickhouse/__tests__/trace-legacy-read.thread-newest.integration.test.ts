/**
 * @vitest-environment node
 * @integration
 * A long thread is read from its newest traces: under the trace ceiling and, when the caller
 * names one, under a byte budget weighed from the stored span sizes before any span is read.
 * Spec: modules/trace/specs/trace-read-service.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../../../__tests__/support/authorization-proofs.fixture.ts";
import { authorizedClickHouseFor } from "../../../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { TraceLegacyReadClickHouseRepository } from "../trace-legacy-read.repository.ts";

const clickHouseConfigured = testClickHouseConfigured();

const tenantId = `test-thread-newest-${nanoid()}`;
const baseMs = Date.now() - 60 * 60 * 1000;
const LONG_THREAD = `thread-long-${nanoid()}`;
const HEAVY_THREAD = `thread-heavy-${nanoid()}`;
const BIG_LAST_THREAD = `thread-big-last-${nanoid()}`;
const LATE_THREAD = `thread-late-${nanoid()}`;
const KB = 1024;

const hexId = () =>
  nanoid(32)
    .replace(/[^a-f0-9]/gi, "0")
    .toLowerCase()
    .padEnd(32, "0");

/** Five traces a minute apart, oldest first. */
const longTraces = Array.from({ length: 5 }, (_, index) => ({
  traceId: hexId(),
  occurredAtMs: baseMs + index * 60_000,
}));
/** Three traces of about 50 KB of stored span each, oldest first. */
const heavyTraces = Array.from({ length: 3 }, (_, index) => ({
  traceId: hexId(),
  occurredAtMs: baseMs + index * 60_000,
  payloadBytes: 50 * KB,
}));
/** A small old trace and a newest trace that alone weighs more than the budget. */
const bigLastTraces = [
  { traceId: hexId(), occurredAtMs: baseMs, payloadBytes: 1 * KB },
  { traceId: hexId(), occurredAtMs: baseMs + 60_000, payloadBytes: 200 * KB },
];

/** Three turns a minute apart. The second one's log arrived first, before the turn began. */
const lateTraces = [
  { traceId: hexId(), occurredAtMs: baseMs, startedAtMs: baseMs },
  { traceId: hexId(), occurredAtMs: baseMs + 30_000, startedAtMs: baseMs + 120_000 },
  { traceId: hexId(), occurredAtMs: baseMs + 60_000, startedAtMs: baseMs + 60_000 },
];

function summaryRow({
  traceId,
  threadId,
  occurredAtMs,
  startedAtMs = 0,
}: {
  traceId: string;
  threadId: string;
  occurredAtMs: number;
  startedAtMs?: number;
}) {
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    Version: "v1",
    Attributes: { "gen_ai.conversation.id": threadId },
    OccurredAt: new Date(occurredAtMs),
    EarliestSpanStartMs: startedAtMs,
    CreatedAt: new Date(occurredAtMs),
    UpdatedAt: new Date(occurredAtMs),
    ComputedIOSchemaVersion: "v1",
    ComputedInput: null,
    ComputedOutput: null,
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
    TopicId: null,
    SubTopicId: null,
    HasAnnotation: null,
    AnnotationIds: [],
  };
}

function spanRow({
  traceId,
  occurredAtMs,
  payloadBytes = 0,
}: {
  traceId: string;
  occurredAtMs: number;
  payloadBytes?: number;
}) {
  const start = new Date(occurredAtMs);
  return {
    ProjectionId: `proj-${nanoid()}`,
    TenantId: tenantId,
    TraceId: traceId,
    SpanId: nanoid(16),
    ParentSpanId: null,
    ParentTraceId: null,
    ParentIsRemote: null,
    Sampled: 1,
    StartTime: start,
    EndTime: new Date(start.getTime() + 25),
    DurationMs: 25,
    SpanName: "agent.run",
    SpanKind: 1,
    ServiceName: "test-service",
    ResourceAttributes: {},
    SpanAttributes: { "gen_ai.input.messages": "x".repeat(payloadBytes) },
    StatusCode: 1,
    StatusMessage: "",
    ScopeName: "test",
    ScopeVersion: null,
    "Events.Timestamp": [],
    "Events.Name": [],
    "Events.Attributes": [],
    "Links.TraceId": [],
    "Links.SpanId": [],
    "Links.Attributes": [],
    DroppedAttributesCount: 0,
    DroppedEventsCount: 0,
    DroppedLinksCount: 0,
    CreatedAt: start,
    UpdatedAt: start,
  };
}

let ch: ClickHouseClient;
let repository: TraceLegacyReadClickHouseRepository;
const authorization = ownProof({ projectId: tenantId });

async function insert(table: string, values: Record<string, unknown>[]) {
  await ch.insert({
    table,
    values,
    format: "JSONEachRow",
    clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
  });
}

const idsOf = (rows: readonly { summary: { traceId: string } }[]) =>
  rows.map((row) => row.summary.traceId).toSorted();

describe.skipIf(!clickHouseConfigured)("TraceLegacyReadClickHouseRepository thread reads", () => {
  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    repository = TraceLegacyReadClickHouseRepository.create({
      clickhouse: authorizedClickHouseFor(ch),
    });
    const threads = [
      { threadId: LONG_THREAD, traces: longTraces },
      { threadId: HEAVY_THREAD, traces: heavyTraces },
      { threadId: BIG_LAST_THREAD, traces: bigLastTraces },
      { threadId: LATE_THREAD, traces: lateTraces },
    ];
    await insert(
      "trace_summaries",
      threads.flatMap(({ threadId, traces }) =>
        traces.map((trace) => summaryRow({ ...trace, threadId })),
      ),
    );
    await insert(
      "stored_spans",
      threads.flatMap(({ traces }) => traces.map((trace) => spanRow(trace))),
    );
  }, 60_000);

  afterAll(async () => {
    if (!ch) return;
    for (const table of ["trace_summaries", "stored_spans"]) {
      await ch.exec({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
        query_params: { tenantId },
      });
    }
  });

  describe("given a thread holding more traces than the read's trace ceiling", () => {
    /** @scenario "A thread longer than the trace ceiling is read from its newest traces" */
    it("reads the newest traces up to the ceiling with their spans", async () => {
      const rows = await repository.findTracesWithSpansByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [LONG_THREAD],
        maxTraces: 3,
        retentionDays: undefined,
      });

      expect(idsOf(rows)).toEqual(idsOf(longTraces.slice(2).map((t) => ({ summary: t }))));
      expect(rows.every((row) => row.spans.length === 1)).toBe(true);
    });

    /** @scenario "A thread trace id read over the ceiling keeps the newest ids" */
    it("answers the newest trace ids up to the ceiling, oldest first", async () => {
      const result = await repository.findTraceIdsByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [LONG_THREAD],
        maxTraces: 3,
      });

      expect(result).toEqual([
        { threadId: LONG_THREAD, traceIds: longTraces.slice(2).map((t) => t.traceId) },
      ]);
    });
  });

  describe("given a thread whose stored spans weigh more than the byte budget", () => {
    /** @scenario "A thread read under a byte budget weighs stored span sizes before reading spans" */
    it("reads only the newest traces whose stored spans fit the budget", async () => {
      const rows = await repository.findTracesWithSpansByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [HEAVY_THREAD],
        maxBytesPerThread: 120 * KB,
        retentionDays: undefined,
      });

      expect(idsOf(rows)).toEqual(idsOf(heavyTraces.slice(1).map((t) => ({ summary: t }))));
    });

    it("counts the ceiling after leaving out the traces that started later", async () => {
      const rows = await repository.findTracesWithSpansByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [HEAVY_THREAD],
        maxTraces: 1,
        startedBeforeMs: heavyTraces.at(-1)!.occurredAtMs,
        retentionDays: undefined,
      });

      expect(idsOf(rows)).toEqual([heavyTraces.at(-2)!.traceId]);
    });

    it("leaves out a trace that started later though its first record came earlier", async () => {
      const rows = await repository.findTracesWithSpansByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [LATE_THREAD],
        startedBeforeMs: baseMs + 60_000,
        retentionDays: undefined,
      });

      expect(idsOf(rows)).toEqual([lateTraces[0]!.traceId]);
    });

    it("reads the newest trace even when it alone weighs more than the budget", async () => {
      const rows = await repository.findTracesWithSpansByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [BIG_LAST_THREAD],
        maxBytesPerThread: 100 * KB,
        retentionDays: undefined,
      });

      expect(idsOf(rows)).toEqual([bigLastTraces[1]!.traceId]);
    });

    it("cuts each thread on its own budget when several are read at once", async () => {
      const rows = await repository.findTracesWithSpansByThreadIds({
        authorization,
        projectId: tenantId,
        threadIds: [HEAVY_THREAD, BIG_LAST_THREAD],
        maxBytesPerThread: 120 * KB,
        retentionDays: undefined,
      });

      expect(idsOf(rows)).toEqual(
        idsOf([...heavyTraces.slice(1), bigLastTraces[1]!].map((t) => ({ summary: t }))),
      );
    });
  });
});
