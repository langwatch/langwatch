/**
 * A page pass over a statement that keeps traces by a spans or evaluations subquery, the online
 * evaluation conditions Tool called, Conversation ended and Evaluation result, and one with a
 * start time over a long history, under a cap.
 * @see specs/lwql/dedup-trace-ids.feature
 */

import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  releaseMigratedCaches,
  startMigratedClickHouse,
} from "../../__tests__/migrated-clickhouse.harness.ts";
import { LangWatchQLAppFunctionStatementsService } from "../../features/provisioning/services/langwatch-ql-app-function-statements.service.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLPassRunService } from "../../services/langwatch-ql-pass-run.service.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const TENANT = "tenant-subquery-memory";
const TRACES = 120_000;
const SPANS_PER_TRACE = 8;
const EVALUATIONS_PER_TRACE = 3;
const ATTRIBUTE_KEYS = 20;
/** Input text per trace: 480 MB over the project, more than twice the cap. */
const INPUT_BYTES = 4_000;
/**
 * Small inserts, because other suites share the 1 GiB test server. An insert's memory grows with
 * the block: with the mapValues bloom index of stored_spans it peaks at 110-225 MiB at 2,000 rows
 * and ~470 MiB at 4,000. The chunk bounds the rows one statement sorts.
 */
const INSERT_BLOCK_ROWS = "1000";
const INSERT_CHUNK_ROWS = 10_000;
const START = "2026-08-01 00:00:00";
const SECONDS_PER_TRACE = 5_184_000 / TRACES;
const MEMORY_CAP_BYTES = "200000000";
/** Half the cap: a cut pass peaks near 20 MB here, the uncut ones grow with the project. */
const MEMORY_MARGIN_BYTES = 100_000_000;
/** The page's traces and their spans and runs, far below the 960,000 spans the project holds. */
const ROWS_READ_CEILING = 200_000;
const CAPPED = { max_memory_usage: MEMORY_CAP_BYTES, max_threads: 4, max_block_size: "65505" };
const PAGE_START = 60_000;
const PAGE_SIZE = 500;

const CONDITIONS = {
  toolCalled:
    "TraceId IN (SELECT TraceId FROM {db}.spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'issue_refund')",
  conversationEnded:
    "TraceId IN (SELECT TraceId FROM {db}.spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')",
  evaluationResult:
    "TraceId IN (SELECT TraceId FROM {db}.evaluations WHERE EvaluatorId = 'monitor_1' AND Label = 'bad')",
} as const;

interface QueryCost {
  memory: number;
  rowsRead: number;
}

const traceIdSql = (n: string) => `concat('t', leftPad(toString(${n}), 8, '0'))`;
const traceId = (n: number) => `t${String(n).padStart(8, "0")}`;
const PAGE = Array.from({ length: PAGE_SIZE }, (_, i) => traceId(PAGE_START + i));

describe("given online evaluation conditions over a busy project's spans and evaluations", () => {
  let ch: ClickHouseClient;
  let database: string;

  beforeAll(async () => {
    const migrated = await startMigratedClickHouse();
    ch = migrated.client;
    database = `${migrated.database}_pass_subquery_memory`;
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
    await ch.command({ query: `CREATE DATABASE ${database}` });
    for (const table of ["trace_summaries", "trace_removals", "stored_spans", "evaluation_runs"]) {
      await ch.command({
        query: `CREATE TABLE ${database}.${table} AS ${migrated.database}.${table}`,
      });
      await ch.command({ query: `SYSTEM STOP MERGES ${database}.${table}` });
    }
    for (const statement of LangWatchQLAppFunctionStatementsService.create().functionStatements()) {
      await ch.command({ query: statement });
    }
    const setup = LangWatchQLViewProvisioningService.create().setupStatements({
      names: {
        database,
        restrictedUser: "unused",
        settingsProfile: "unused",
        keyMapTable: "unused",
        tenantSetting: "custom_unused",
      },
      sourceDatabase: database,
      views: LWQL_VIEW_CATALOG.filter((view) =>
        ["traces", "spans", "evaluations"].includes(view.name),
      ),
      dedup: SHIPPED_LWQL_DEDUP,
    });
    for (const query of setup) await ch.command({ query });

    const insertSettings = {
      max_insert_block_size: INSERT_BLOCK_ROWS,
      min_insert_block_size_rows: INSERT_BLOCK_ROWS,
      max_block_size: INSERT_BLOCK_ROWS,
      max_threads: 1,
      max_insert_threads: "1",
    };
    async function insertInChunks({
      total,
      query,
    }: {
      total: number;
      query: (range: string) => string;
    }) {
      await releaseMigratedCaches(ch);
      for (let from = 0; from < total; from += INSERT_CHUNK_ROWS) {
        const count = Math.min(INSERT_CHUNK_ROWS, total - from);
        await ch.command({
          query: query(`numbers(${from}, ${count})`),
          clickhouse_settings: insertSettings,
        });
        // The server's limit counts memory the allocator keeps after an insert has freed it.
        await releaseMigratedCaches(ch);
      }
    }
    const occurredAt = (n: string) =>
      `toDateTime64('${START}', 3) + toIntervalSecond(intDiv(${n} * 5184000, ${TRACES}))`;
    await insertInChunks({
      total: TRACES,
      query: (range) =>
        `INSERT INTO ${database}.trace_summaries (TenantId, TraceId, Version, Attributes, OccurredAt, CreatedAt, UpdatedAt, ComputedInput) ` +
        `SELECT '${TENANT}', ${traceIdSql("number")}, '1', map('gen_ai.conversation.id', toString(number % 997)), ` +
        `${occurredAt("number")}, ${occurredAt("number")}, ${occurredAt("number")}, repeat('i', ${INPUT_BYTES}) ` +
        `FROM ${range} ORDER BY number`,
    });
    // One tool span per trace, issue_refund on every 50th; every 40th trace ends its conversation.
    const traceOfSpan = `intDiv(number, ${SPANS_PER_TRACE})`;
    await insertInChunks({
      total: TRACES * SPANS_PER_TRACE,
      query: (range) =>
        `INSERT INTO ${database}.stored_spans (TenantId, TraceId, SpanId, StartTime, EndTime, SpanName, SpanAttributes, ScopeName) ` +
        `SELECT '${TENANT}', ${traceIdSql(traceOfSpan)}, toString(number), ` +
        `${occurredAt(traceOfSpan)}, ${occurredAt(traceOfSpan)}, ` +
        `multiIf(number % ${SPANS_PER_TRACE} = 1, if(${traceOfSpan} % 50 = 0, 'issue_refund', 'lookup_order'), 'llm'), ` +
        `mapUpdate(CAST(mapFromArrays(arrayMap(i -> concat('attr.key_', toString(i)), range(${ATTRIBUTE_KEYS})), ` +
        `arrayMap(i -> repeat('v', 60), range(${ATTRIBUTE_KEYS}))) AS Map(LowCardinality(String), String)), ` +
        `CAST(multiIf(number % ${SPANS_PER_TRACE} = 1, map('langwatch.span.type', 'tool'), ` +
        `number % ${SPANS_PER_TRACE} = 7 AND ${traceOfSpan} % 40 = 0, map('langwatch.conversation.ended', 'true'), ` +
        `map('langwatch.span.type', 'llm')) AS Map(LowCardinality(String), String))), 'scope' ` +
        `FROM ${range} ORDER BY number`,
    });
    // Run e is judged by monitor_(e % 3) on trace e / 3, and every 7th run is labelled bad.
    const traceOfRun = `intDiv(number, ${EVALUATIONS_PER_TRACE})`;
    await insertInChunks({
      total: TRACES * EVALUATIONS_PER_TRACE,
      query: (range) =>
        `INSERT INTO ${database}.evaluation_runs (TenantId, EvaluationId, Version, EvaluatorId, EvaluatorType, TraceId, Status, Passed, Label, Details, ScheduledAt, UpdatedAt, LastProcessedEventId) ` +
        `SELECT '${TENANT}', concat('e', toString(number)), '1', concat('monitor_', toString(number % ${EVALUATIONS_PER_TRACE})), 'llm_judge', ` +
        `${traceIdSql(traceOfRun)}, 'processed', toUInt8(number % 7 != 0), if(number % 7 = 0, 'bad', 'good'), repeat('d', 200), ` +
        `${occurredAt(traceOfRun)}, ${occurredAt(traceOfRun)}, '' ` +
        `FROM ${range} ORDER BY number`,
    });
  }, 280_000);

  afterAll(async () => {
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  });

  async function costOf(queryId: string): Promise<QueryCost> {
    // The server queues QueryFinish after the last byte is sent, so one flush can race it.
    const row = await vi.waitFor(
      async () => {
        await ch.command({ query: "SYSTEM FLUSH LOGS" });
        const log = await ch.query({
          query:
            "SELECT memory_usage AS memory, read_rows AS rowsRead FROM system.query_log " +
            "WHERE query_id = {id:String} AND type = 'QueryFinish'",
          query_params: { id: queryId },
          format: "JSONEachRow",
        });
        const [found] = await log.json<{ memory: string; rowsRead: string }>();
        if (!found) throw new Error(`no query_log entry for ${queryId}`);
        return found;
      },
      { timeout: 10_000, interval: 200 },
    );
    return { memory: Number(row.memory), rowsRead: Number(row.rowsRead) };
  }

  const runCondition = (condition: keyof typeof CONDITIONS) =>
    runPage({
      name: condition,
      sql:
        `SELECT TraceId FROM ${database}.traces ` +
        `WHERE ${CONDITIONS[condition].replace("{db}", database)}`,
    });

  /** The page pass as the service runs it, and the cost of the query it sent. */
  async function runPage({
    name,
    sql,
    views = LWQL_VIEW_CATALOG,
  }: {
    name: string;
    sql: string;
    /** The catalogue the pass finds its twins in; none sends the statement as written. */
    views?: readonly LangWatchQLViewDefinition[];
  }) {
    let cost: QueryCost | undefined;
    let sent = "";
    const result = await LangWatchQLPassRunService.create().run({
      sql,
      pass: { kind: "page", traceIds: PAGE },
      database,
      views,
      query: async (composed) => {
        const queryId = `subquery-memory-${name}-${Date.now()}`;
        sent = composed.sql;
        const response = await ch.query({
          query: composed.sql,
          query_params: { ...composed.parameters },
          query_id: queryId,
          format: "JSONEachRow",
          clickhouse_settings: CAPPED,
        });
        const rows = await response.json<{ TraceId: string }>();
        cost = await costOf(queryId);
        return { rows };
      },
    });
    if (!cost) throw new Error("the pass sent no query");
    return { traceIds: result.rows.map(({ TraceId }) => TraceId), cost, sent };
  }

  /** The subquery's WHERE as the pass sent it: cut to the page's traces first. */
  const CUT = "WHERE TraceId IN ({lwql_hydration_trace_ids:Array(String)}) AND (";

  const pageWhere = (keep: (n: number) => boolean) => PAGE.filter((_, i) => keep(PAGE_START + i));

  describe("when a page pass keeps the traces that called a tool", () => {
    /** @scenario "Online evaluation conditions on spans and evaluations stay well under the memory cap" */
    /** @scenario "Online evaluation matching reads a trace's tool names from its spans" */
    it("answers the page's matches, reading only the page's spans, under half the cap", async () => {
      const { traceIds, cost, sent } = await runCondition("toolCalled");

      expect(sent).toContain(`spans ${CUT}`);
      expect(traceIds).toEqual(pageWhere((n) => n % 50 === 0));
      expect(cost.memory).toBeLessThan(MEMORY_MARGIN_BYTES);
      expect(cost.rowsRead).toBeLessThan(ROWS_READ_CEILING);
    });
  });

  describe("when a page pass keeps the traces whose conversation ended", () => {
    /** @scenario "Online evaluation conditions on spans and evaluations stay well under the memory cap" */
    /** @scenario "Online evaluation matching reads a trace's conversation end from its spans" */
    it("answers the page's matches, reading only the page's spans, under half the cap", async () => {
      const { traceIds, cost, sent } = await runCondition("conversationEnded");

      expect(sent).toContain(`spans ${CUT}`);
      expect(traceIds).toEqual(pageWhere((n) => n % 40 === 0));
      expect(cost.memory).toBeLessThan(MEMORY_MARGIN_BYTES);
      expect(cost.rowsRead).toBeLessThan(ROWS_READ_CEILING);
    });
  });

  describe("when a page pass keeps the traces another evaluation labelled bad", () => {
    /** @scenario "Online evaluation conditions on spans and evaluations stay well under the memory cap" */
    it("answers the page's matches, reading only the page's runs, under half the cap", async () => {
      const { traceIds, cost, sent } = await runCondition("evaluationResult");

      expect(sent).toContain(
        `evaluations__ids(lwql_trace_ids = {lwql_hydration_trace_ids:Array(String)}) AS evaluations ${CUT}`,
      );
      // monitor_1 judged trace n in run 3n + 1, labelled bad when that run is a multiple of 7.
      expect(traceIds).toEqual(pageWhere((n) => (3 * n + 1) % 7 === 0));
      expect(cost.memory).toBeLessThan(MEMORY_MARGIN_BYTES);
      expect(cost.rowsRead).toBeLessThan(ROWS_READ_CEILING);
    });
  });

  describe("when a page pass with a start time reads the traces' input", () => {
    /** @scenario "A windowed page pass over a long history stays under the memory cap" */
    it("answers the page from the start time on, reading only the page's traces", async () => {
      const firstInside = PAGE_START + 100;
      const { traceIds, cost, sent } = await runPage({
        name: "windowed",
        sql: scopeLangWatchQL({
          sql: `SELECT TraceId, CapturedInput AS input FROM ${database}.traces`,
          database,
          views: LWQL_VIEW_CATALOG,
          memberWindows: [
            {
              projectId: TENANT,
              from: Date.parse(`${START}Z`) + firstInside * SECONDS_PER_TRACE * 1000,
            },
          ],
          projectIds: [TENANT],
        }),
      });

      expect(sent).toContain(`(SELECT * FROM ${database}.traces__ids(`);
      expect(traceIds).toEqual(pageWhere((n) => n >= firstInside));
      expect(cost.memory).toBeLessThan(MEMORY_MARGIN_BYTES);
      expect(cost.rowsRead).toBeLessThan(TRACES / 2);
    });
  });

  describe("when a page pass with a start time reads one evaluator's runs", () => {
    /** @scenario "A windowed evaluations page reads only its own traces' runs" */
    it("answers the rows of the read as written, through the twin, for less memory", async () => {
      const sql = scopeLangWatchQL({
        sql: `SELECT TraceId, EvaluationId FROM ${database}.evaluations WHERE EvaluatorId = 'monitor_1'`,
        database,
        views: LWQL_VIEW_CATALOG,
        memberWindows: [{ projectId: TENANT, from: Date.parse(`${START}Z`) + 1000 }],
        projectIds: [TENANT],
      });

      const cut = await runPage({ name: "windowed-runs", sql });
      const asWritten = await runPage({ name: "windowed-runs-as-written", sql, views: [] });

      expect(cut.sent).toContain(`(SELECT * FROM ${database}.evaluations__ids(`);
      expect(asWritten.sent).not.toContain("__ids(");
      expect(cut.traceIds).toEqual(PAGE);
      expect(asWritten.traceIds).toEqual(PAGE);
      expect(cut.cost.memory).toBeLessThan(asWritten.cost.memory);
      expect(cut.cost.rowsRead).toBeLessThan(asWritten.cost.rowsRead);
    });
  });

  describe("when the same statement is read as written, without the cut", () => {
    /** @scenario "Online evaluation conditions on spans and evaluations stay well under the memory cap" */
    it("reads every span of the project, which is what the cut avoids", async () => {
      const queryId = `subquery-memory-as-written-${Date.now()}`;
      const response = await ch.query({
        query:
          `SELECT TraceId FROM ${database}.traces ` +
          `WHERE TraceId IN ({page:Array(String)}) AND ${CONDITIONS.toolCalled.replace("{db}", database)}`,
        query_params: { page: PAGE },
        query_id: queryId,
        format: "JSONEachRow",
        clickhouse_settings: CAPPED,
      });
      await response.json();
      const cost = await costOf(queryId);

      expect(cost.rowsRead).toBeGreaterThanOrEqual(TRACES * SPANS_PER_TRACE);
    });
  });
});
