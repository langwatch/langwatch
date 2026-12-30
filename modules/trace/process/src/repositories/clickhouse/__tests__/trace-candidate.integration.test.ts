/** @vitest-environment node */

/**
 * The stored traces a background job walks, read from `trace_analytics`.
 * @see modules/trace/specs/trace-candidates.feature
 * @see modules/ops/specs/model-shutdown-mail.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { TraceCandidatePageInput } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseTraceCandidateRepository } from "../clickhouse.trace-candidate.repository.ts";
import { traceResolverFor } from "./support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "./support/clickhouse-endpoint.support.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const run = nanoid(8);
const now = Math.floor(Date.now() / DAY_MS) * DAY_MS;

let ch: ClickHouseClient;
let repo: ClickHouseTraceCandidateRepository;

const clock = (ms: number): string => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

type Stored = {
  traceId: string;
  at: number;
  /** When this version of the row was written; the trace's own time unless a test says. */
  updatedAt?: number;
  origin?: string;
  attributes?: Record<string, string>;
  conversationId?: string;
};

async function store({ tenantId, traces }: { tenantId: string; traces: readonly Stored[] }) {
  await ch.insert({
    table: "trace_analytics",
    values: traces.map((trace) => ({
      TenantId: tenantId,
      TraceId: trace.traceId,
      Version: "v1",
      OccurredAt: clock(trace.at),
      CreatedAt: clock(trace.at),
      UpdatedAt: clock(trace.updatedAt ?? trace.at),
      Origin: trace.origin ?? "application",
      ConversationId: trace.conversationId ?? null,
      Attributes: trace.attributes ?? {},
    })),
    format: "JSONEachRow",
    clickhouse_settings: {
      async_insert: 0,
      wait_for_async_insert: 0,
      date_time_input_format: "best_effort",
    },
  });
}

/** The rows ClickHouse plans to read for the page the listing asks. */
async function rowsPlannedFor(input: TraceCandidatePageInput): Promise<number> {
  const asked: { query: string; query_params?: Record<string, unknown> }[] = [];
  const recording = ClickHouseTraceCandidateRepository.create({
    resolveClient: async (tenantId) => {
      const client = await traceResolverFor(ch)(tenantId);
      return {
        query: (statement) => {
          asked.push(statement);
          return client.query(statement);
        },
      };
    },
  });
  await recording.findPage(input);
  const [statement] = asked;
  if (!statement) throw new Error("The listing asked nothing");
  const plan = await ch.query({
    query: `EXPLAIN ESTIMATE ${statement.query}`,
    query_params: statement.query_params,
    format: "JSONEachRow",
  });
  const rows = await plan.json<{ table: string; rows: string }>();
  return rows
    .filter((row) => row.table === "trace_analytics")
    .reduce((sum, row) => sum + Number(row.rows), 0);
}

describe.skipIf(!testClickHouseConfigured())("the stored trace listing (real ClickHouse)", () => {
  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    repo = ClickHouseTraceCandidateRepository.create({ resolveClient: traceResolverFor(ch) });
  }, 280_000);

  afterAll(async () => {
    for (const table of ["trace_analytics", "trace_summaries", "stored_spans"]) {
      await ch?.command({
        query: `ALTER TABLE ${table} DELETE WHERE endsWith(TenantId, {run:String})`,
        query_params: { run },
      });
    }
  });

  describe("given five traces over two days and another project's trace", () => {
    const projectId = `candidates-pages-${run}`;
    const range = { projectId, from: now - 2 * DAY_MS, to: now };

    beforeAll(async () => {
      const at = [40, 30, 20, 20, 2].map((hours) => now - hours * HOUR_MS);
      await store({
        tenantId: projectId,
        traces: at.map((time, index) => ({
          traceId: `t${index}`,
          at: time,
          ...(index === 4 ? { conversationId: "c1" } : {}),
        })),
      });
      await store({
        tenantId: `candidates-other-${run}`,
        traces: [{ traceId: "other", at: now - HOUR_MS }],
      });
    });

    /** @scenario "A page of stored traces lists the newest first and the next page goes on after it" */
    it("holds each trace once over the pages, newest first", async () => {
      const first = await repo.findPage({ ...range, limit: 2 });
      const second = await repo.findPage({ ...range, limit: 2, before: first.at(-1) });
      const third = await repo.findPage({ ...range, limit: 2, before: second.at(-1) });
      const last = await repo.findPage({ ...range, limit: 2, before: third.at(-1) });

      const pages = [first, second, third, last].map((page) => page.map((row) => row.traceId));
      expect(pages).toEqual([["t4", "t3"], ["t2", "t1"], ["t0"], []]);
      expect(first[0]).toEqual({
        traceId: "t4",
        occurredAt: now - 2 * HOUR_MS,
        conversationId: "c1",
        isBlockedWithoutOutput: false,
      });
      expect(first[1]?.conversationId).toBeNull();
      expect(await repo.count(range)).toBe(5);
    });
  });

  describe("given a trace written twice at the same time", () => {
    const projectId = `candidates-versions-${run}`;
    const range = { projectId, from: now - DAY_MS, to: now };

    /** @scenario "A trace with several stored versions is read at its newest" */
    it("pages and samples the version written last", async () => {
      const at = now - HOUR_MS;
      const older = { at, updatedAt: at + 1_000 };
      const newer = { at, updatedAt: at + 2_000, conversationId: "c-new" };
      // Both orders of insertion, each version in a part of its own.
      await store({ tenantId: projectId, traces: [{ traceId: "a", ...older }] });
      await store({ tenantId: projectId, traces: [{ traceId: "a", ...newer }] });
      await store({ tenantId: projectId, traces: [{ traceId: "b", ...newer }] });
      await store({ tenantId: projectId, traces: [{ traceId: "b", ...older }] });

      const paged = await repo.findPage({ ...range, limit: 10 });
      const sampled = await repo.findSample({ ...range, everyNth: 1, limit: 10 });

      expect(paged.map((row) => row.conversationId)).toEqual(["c-new", "c-new"]);
      expect(sampled.map((row) => row.conversationId)).toEqual(["c-new", "c-new"]);
    });
  });

  describe("given traces a guardrail blocked", () => {
    const projectId = `candidates-blocked-${run}`;
    const range = { projectId, from: now - DAY_MS, to: now };
    const at = now - HOUR_MS;

    /** One stored version of the trace's summary. */
    const summary = (row: {
      traceId: string;
      blocked: boolean;
      output: string | null;
      updatedAt?: number;
    }) => ({
      ProjectionId: `projection-${row.traceId}`,
      TenantId: projectId,
      TraceId: row.traceId,
      Version: "v1",
      OccurredAt: clock(at),
      CreatedAt: clock(at),
      UpdatedAt: clock(row.updatedAt ?? at),
      ComputedIOSchemaVersion: "v1",
      ComputedOutput: row.output,
      BlockedByGuardrail: row.blocked,
      SpanCount: 1,
    });

    /** @scenario "A listed trace says when a guardrail blocked it without an output" */
    it("marks only the ones that are blocked and have no output now", async () => {
      const ids = ["answered", "blocked", "blocked-empty", "blocked-with-output", "later-answered"];
      await store({ tenantId: projectId, traces: ids.map((traceId) => ({ traceId, at })) });
      await ch.insert({
        table: "trace_summaries",
        values: [
          summary({ traceId: "answered", blocked: false, output: "yes" }),
          summary({ traceId: "blocked", blocked: true, output: null }),
          summary({ traceId: "blocked-empty", blocked: true, output: "" }),
          summary({ traceId: "blocked-with-output", blocked: true, output: "sorry" }),
          summary({ traceId: "later-answered", blocked: true, output: null }),
          summary({
            traceId: "later-answered",
            blocked: true,
            output: "sorry",
            updatedAt: at + 1_000,
          }),
        ],
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
      });

      const paged = await repo.findPage({ ...range, limit: 10 });
      const sampled = await repo.findSample({ ...range, everyNth: 1, limit: 10 });

      for (const listed of [paged, sampled]) {
        expect(listed).toHaveLength(ids.length);
        const blocked = listed.filter((row) => row.isBlockedWithoutOutput);
        expect(blocked.map((row) => row.traceId).toSorted()).toEqual(["blocked", "blocked-empty"]);
      }
    });
  });

  describe("given traces the evaluation trigger does not judge", () => {
    const projectId = `candidates-guards-${run}`;
    const range = { projectId, from: now - DAY_MS, to: now };

    /** @scenario "The listing leaves out what the evaluation trigger does not judge" */
    it("lists, counts and samples only the judgeable trace", async () => {
      const at = now - HOUR_MS;
      await store({
        tenantId: projectId,
        traces: [
          { traceId: "kept", at },
          { traceId: "no-origin", at, origin: "" },
          { traceId: "own-run", at, attributes: { "langwatch.reserved.causality_depth": "1" } },
          { traceId: "removed", at },
        ],
      });
      await ch.insert({
        table: "trace_removals",
        values: [
          {
            TenantId: projectId,
            TraceId: "removed",
            State: "archived",
            OccurredAt: clock(at),
            RemovedAt: clock(now),
            RemovedByUserId: "user-ana",
            EraseAt: clock(now + 90 * DAY_MS),
            RequestId: "",
            UpdatedAt: clock(now),
          },
        ],
        format: "JSONEachRow",
        clickhouse_settings: { date_time_input_format: "best_effort" },
      });

      const listed = await repo.findPage({ ...range, limit: 10 });
      const sampled = await repo.findSample({ ...range, everyNth: 1, limit: 10 });

      expect(listed.map((row) => row.traceId)).toEqual(["kept"]);
      expect(sampled.map((row) => row.traceId)).toEqual(["kept"]);
      expect(await repo.count(range)).toBe(1);
    });
  });

  describe("given traces that name the prompts they ran", () => {
    const projectId = `candidates-prompts-${run}`;
    const range = { projectId, from: now - DAY_MS, to: now };
    const naming = (...ids: string[]) => ({ "langwatch.prompt_ids": JSON.stringify(ids) });

    /** @scenario "The prompts a project ran are read from its traces" */
    it("answers each prompt of the range once", async () => {
      const at = now - HOUR_MS;
      await store({
        tenantId: projectId,
        traces: [
          { traceId: "both", at, attributes: naming("greeting", "refund:3") },
          { traceId: "again", at, attributes: naming("greeting") },
          { traceId: "none", at },
          { traceId: "older", at: now - 2 * DAY_MS, attributes: naming("retired") },
        ],
      });

      expect(await repo.findPromptIds(range)).toEqual(["greeting", "refund:3"]);
    });
  });

  describe("given traces people voted on", () => {
    const projectId = `candidates-thumbs-${run}`;
    const range = { projectId, from: now - DAY_MS, to: now };

    /** The span a tracked event is stored as. */
    const vote = ({ traceId, at, value }: { traceId: string; at: number; value: string }) => ({
      ProjectionId: `projection-${nanoid()}`,
      TenantId: projectId,
      TraceId: traceId,
      SpanId: nanoid(),
      ParentSpanId: null,
      ParentTraceId: null,
      ParentIsRemote: null,
      Sampled: 1,
      StartTime: clock(at),
      EndTime: clock(at),
      DurationMs: 0,
      SpanName: "langwatch.track_event",
      SpanKind: 1,
      ServiceName: "",
      ResourceAttributes: {},
      SpanAttributes: {},
      StatusCode: 1,
      StatusMessage: null,
      ScopeName: "test",
      ScopeVersion: null,
      "Events.Timestamp": [clock(at)],
      "Events.Name": ["thumbs_up_down"],
      "Events.Attributes": [{ "event.metrics.vote": value }],
      "Links.TraceId": [],
      "Links.SpanId": [],
      "Links.Attributes": [],
      DroppedAttributesCount: 0,
      DroppedEventsCount: 0,
      DroppedLinksCount: 0,
      CreatedAt: clock(at),
      UpdatedAt: clock(at),
    });

    /** @scenario "The traces with a thumbs down are listed by their latest vote" */
    it("lists only the traces whose latest vote is a thumbs down", async () => {
      await ch.insert({
        table: "stored_spans",
        values: [
          vote({ traceId: "down", at: now - 2 * HOUR_MS, value: "-1" }),
          vote({ traceId: "again", at: now - 9 * HOUR_MS, value: "1" }),
          vote({ traceId: "again", at: now - HOUR_MS, value: "-1" }),
          vote({ traceId: "up", at: now - HOUR_MS, value: "1" }),
          vote({ traceId: "changed", at: now - 3 * HOUR_MS, value: "-1" }),
          vote({ traceId: "changed", at: now - HOUR_MS, value: "1" }),
          vote({ traceId: "softened", at: now - 3 * HOUR_MS, value: "-1" }),
          vote({ traceId: "softened", at: now - HOUR_MS, value: "0.5" }),
          vote({ traceId: "older", at: now - 30 * HOUR_MS, value: "-1" }),
          vote({ traceId: "gone", at: now - HOUR_MS, value: "-1" }),
        ],
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
      });
      await ch.insert({
        table: "trace_removals",
        values: [
          {
            TenantId: projectId,
            TraceId: "gone",
            State: "archived",
            OccurredAt: clock(now - HOUR_MS),
            RemovedAt: clock(now),
            RemovedByUserId: "user-ana",
            EraseAt: clock(now + 90 * DAY_MS),
            RequestId: "",
            UpdatedAt: clock(now),
          },
        ],
        format: "JSONEachRow",
        clickhouse_settings: { date_time_input_format: "best_effort" },
      });

      expect(await repo.findThumbsDown({ ...range, limit: 10 })).toEqual(["again", "down"]);
      expect(await repo.findThumbsDown({ ...range, limit: 1 })).toEqual(["again"]);
    });
  });

  describe("given a project with traces over 20 weeks", () => {
    const projectId = `candidates-bounded-${run}`;

    /** @scenario "A page reads its own day, not the project's history" */
    it("reads a small part of the project's rows for a page of the last day", async () => {
      const total = 140 * 1_000;
      await ch.command({
        query: `
          INSERT INTO trace_analytics
            (TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, Origin)
          SELECT {tenantId:String}, toString(generateUUIDv4()), 'v1', At, At, At, 'application'
          FROM (
            SELECT fromUnixTimestamp64Milli(
              toInt64({now:Int64} - (number + 1) * ${DAY_MS / 1_000})
            ) AS At
            FROM numbers(${total})
          )`,
        query_params: { tenantId: projectId, now },
      });

      const day = { projectId, from: now - DAY_MS, to: now, limit: 500 };

      expect(await repo.findPage(day)).toHaveLength(500);
      expect(await rowsPlannedFor(day)).toBeLessThan(total / 4);
    }, 120_000);
  });

  describe("given 400 traces over 20 days", () => {
    const projectId = `candidates-sample-${run}`;
    const range = { projectId, from: now - 20 * DAY_MS, to: now };

    /** @scenario "A sample is spread over the range and is the same on every read" */
    it("samples the same traces twice, from both halves of the range", async () => {
      await store({
        tenantId: projectId,
        traces: Array.from({ length: 400 }, (_, index) => ({
          traceId: `sample-${index}`,
          at: now - (index + 1) * ((20 * DAY_MS) / 401),
        })),
      });

      const first = await repo.findSample({ ...range, everyNth: 10, limit: 1_000 });
      const second = await repo.findSample({ ...range, everyNth: 10, limit: 1_000 });

      const middle = now - 10 * DAY_MS;
      expect(second).toEqual(first);
      expect(first.length).toBeGreaterThan(15);
      expect(first.length).toBeLessThan(80);
      expect(first.some((row) => row.occurredAt < middle)).toBe(true);
      expect(first.some((row) => row.occurredAt >= middle)).toBe(true);
    });
  });
});
