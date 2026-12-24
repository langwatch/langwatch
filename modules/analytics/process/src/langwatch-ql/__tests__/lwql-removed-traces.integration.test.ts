/**
 * ADR-217 §4: the LangWatchQL views over tables that name a trace leave out a trace whose latest
 * removal is not a restore, and spend views keep its cost, over the shipped migrations.
 * Spec: modules/trace/specs/trace-removal.feature, specs/lwql/removed-traces.feature
 * @vitest-environment node
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../__tests__/migrated-clickhouse.harness.ts";
import { postgresEngineColumnType } from "../../features/provisioning/rules/lwql-postgres-engine-type.rules.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { pickLwqlViewByName } from "../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";

const run = nanoid(8).replace(/[^a-zA-Z0-9]/g, "x");
const TENANT = `lwql-removal-${run}`;
const KEPT = `kept-${run}`;
const ARCHIVED = `archived-${run}`;
const RESTORED = `restored-${run}`;
const DELETED = `deleted-${run}`;
const TRACES = [KEPT, ARCHIVED, RESTORED, DELETED];
const SOURCES = [
  "trace_summaries",
  "stored_spans",
  "evaluation_runs",
  "gateway_spend",
  "trace_removals",
  "log_records",
  "simulation_runs",
  "coding_agent_sessions",
  "governance_kpis",
];
const VIEWS = [
  "traces",
  "spans",
  "evaluations",
  "gateway_request_spend",
  "logs",
  "simulations",
  "coding_sessions",
  "governance_hourly_kpis",
  "annotations",
];
const KEY_MAP = `lwql_removed_traces_map_${run}`;
const AT = "2026-11-20 10:00:00.000";
const KEPT_COST_NANO_USD = 250_000_000;
const ARCHIVED_COST_NANO_USD = 400_000_000;

let ch: ClickHouseClient;
let source: string;
let database: string;

/** One removal marker; a later `UpdatedAt` is the trace's latest state. */
function removal({ traceId, state, at }: { traceId: string; state: string; at: string }) {
  return (
    `('${TENANT}', '${traceId}', '${state}', toDateTime64('${AT}', 3), toDateTime64('${at}', 3), ` +
    `'user-ana', toDateTime64('2027-02-18 10:00:00.000', 3), '', toDateTime64('${at}', 3))`
  );
}

async function insertRemovals(rows: string[]): Promise<void> {
  await ch.command({
    query:
      `INSERT INTO ${source}.trace_removals ` +
      `(TenantId, TraceId, State, OccurredAt, RemovedAt, RemovedByUserId, EraseAt, RequestId, UpdatedAt) ` +
      `VALUES ${rows.join(", ")}`,
  });
}

async function traceIdsIn(view: string): Promise<string[]> {
  const result = await ch.query({
    query: `SELECT DISTINCT TraceId FROM ${database}.${view} WHERE TenantId = {tenant:String} ORDER BY TraceId`,
    query_params: { tenant: TENANT },
    format: "JSONEachRow",
  });
  const rows = await result.json<{ TraceId: string | null }>();
  return rows.map((row) => row.TraceId ?? "");
}

async function rowsOf<Row>(query: string): Promise<Row[]> {
  const result = await ch.query({
    query,
    query_params: { tenant: TENANT },
    format: "JSONEachRow",
  });
  return result.json<Row>();
}

/** The mapped PostgreSQL table a view reads, as a local one with the mapping's columns. */
async function createMappedTable(view: LangWatchQLViewDefinition): Promise<void> {
  const columns = view.columns.map(
    ({ name, type }) => `\`${name}\` ${postgresEngineColumnType(type)}`,
  );
  await ch.command({
    query: `CREATE TABLE ${database}.${view.sourceTable} (${columns.join(", ")}) ENGINE = MergeTree ORDER BY tuple()`,
  });
}

beforeAll(async () => {
  const migrated = await startMigratedClickHouse();
  ch = migrated.client;
  source = migrated.database;
  database = `${migrated.database}_removed_traces`;
  await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await ch.command({ query: `CREATE DATABASE ${database}` });
  const views = VIEWS.map((name) => {
    const view = pickLwqlViewByName(name);
    if (!view) throw new Error(`the shipped catalogue has no ${name} view`);
    return view;
  });
  await ch.command({
    query: `CREATE TABLE ${source}.${KEY_MAP} (KeyHash String, TenantId String) ENGINE = MergeTree ORDER BY KeyHash`,
  });
  await ch.command({
    query: `INSERT INTO ${source}.${KEY_MAP} VALUES ('hash', '${TENANT}')`,
  });
  for (const view of views.filter((entry) => entry.postgres)) await createMappedTable(view);
  const setup = LangWatchQLViewProvisioningService.create().setupStatements({
    names: {
      database,
      restrictedUser: "unused",
      settingsProfile: "unused",
      keyMapTable: KEY_MAP,
      tenantSetting: "custom_unused",
    },
    sourceDatabase: source,
    views,
    dedup: SHIPPED_LWQL_DEDUP,
  });
  for (const query of setup) await ch.command({ query });

  const values = (row: (traceId: string) => string) => TRACES.map(row).join(", ");
  await ch.command({
    query:
      `INSERT INTO ${source}.trace_summaries (TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt) ` +
      `VALUES ${values((traceId) => `('${TENANT}', '${traceId}', '1', '${AT}', '${AT}', '${AT}')`)}`,
  });
  await ch.command({
    query:
      `INSERT INTO ${source}.stored_spans (TenantId, TraceId, SpanId, StartTime, EndTime, CreatedAt, UpdatedAt) ` +
      `VALUES ${values((traceId) => `('${TENANT}', '${traceId}', 'span-${traceId}', '${AT}', '${AT}', '${AT}', '${AT}')`)}`,
  });
  await ch.command({
    query:
      `INSERT INTO ${source}.evaluation_runs (TenantId, EvaluationId, Version, TraceId, Status, ScheduledAt, CreatedAt, UpdatedAt) ` +
      `VALUES ${values((traceId) => `('${TENANT}', 'eval-${traceId}', '1', '${traceId}', 'processed', '${AT}', '${AT}', '${AT}')`)}`,
  });
  await ch.command({
    query:
      `INSERT INTO ${source}.gateway_spend (TenantId, GatewayRequestId, OrganizationId, VirtualKeyId, ` +
      `TraceId, Model, Status, CostNanoUSD, OccurredAt, EventTimestamp) VALUES ` +
      [
        [KEPT, KEPT_COST_NANO_USD],
        [ARCHIVED, ARCHIVED_COST_NANO_USD],
      ]
        .map(
          ([traceId, cost]) =>
            `('${TENANT}', 'request-${traceId}', 'org', 'vk-support', '${traceId}', 'gpt-5', ` +
            `'settled', ${cost}, '${AT}', 1)`,
        )
        .join(", "),
  });
  const logRecords = [
    { id: "kept", correlation: KEPT, wire: KEPT },
    { id: "archived", correlation: ARCHIVED, wire: ARCHIVED },
    { id: "deleted", correlation: DELETED, wire: "" },
    { id: "archived-on-the-wire", correlation: KEPT, wire: ARCHIVED },
    { id: "no-trace", correlation: "", wire: "" },
  ];
  await ch.insert({
    table: `${source}.log_records`,
    values: logRecords.map(({ id, correlation, wire }) => ({
      TenantId: TENANT,
      RecordId: id,
      EventName: id,
      CorrelationTraceId: correlation,
      WireTraceId: wire,
      TimeUnixMs: AT,
    })),
    format: "JSONEachRow",
  });
  await ch.insert({
    table: `${source}.simulation_runs`,
    values: [
      { id: "kept-run", traceIds: [KEPT, RESTORED] },
      { id: "archived-run", traceIds: [KEPT, ARCHIVED] },
      { id: "no-trace-run", traceIds: [] },
    ].map(({ id, traceIds }) => ({
      ProjectionId: id,
      TenantId: TENANT,
      ScenarioRunId: id,
      Version: "1",
      TraceIds: traceIds,
      StartedAt: AT,
      CreatedAt: AT,
      UpdatedAt: AT,
    })),
    format: "JSONEachRow",
  });
  await ch.insert({
    table: `${source}.coding_agent_sessions`,
    values: [
      {
        TenantId: TENANT,
        SessionId: "session",
        Version: "1",
        TraceIds: [KEPT, ARCHIVED],
        StartedAt: AT,
        CreatedAt: AT,
        UpdatedAt: AT,
      },
    ],
    format: "JSONEachRow",
  });
  await ch.insert({
    table: `${source}.governance_kpis`,
    values: [
      [KEPT, KEPT_COST_NANO_USD],
      [DELETED, ARCHIVED_COST_NANO_USD],
    ].map(([traceId, cost]) => ({
      TenantId: TENANT,
      SourceId: "source",
      SourceType: "otel",
      HourBucket: "2026-11-20 10:00:00",
      TraceId: traceId,
      SpendUsd: Number(cost) / 1e9,
      LastEventOccurredAt: AT,
    })),
    format: "JSONEachRow",
  });
  await ch.insert({
    table: `${database}.${pickLwqlViewByName("annotations")?.sourceTable}`,
    values: [KEPT, ARCHIVED].map((traceId) => ({
      TenantId: TENANT,
      AnnotationId: `annotation-${traceId}`,
      TraceId: traceId,
      Comment: `about ${traceId}`,
    })),
    format: "JSONEachRow",
  });
  await insertRemovals([
    removal({ traceId: ARCHIVED, state: "archived", at: "2026-11-21 09:00:00.000" }),
    removal({ traceId: RESTORED, state: "archived", at: "2026-11-21 09:00:00.000" }),
    removal({ traceId: RESTORED, state: "restored", at: "2026-11-21 10:00:00.000" }),
    removal({ traceId: DELETED, state: "deleted", at: "2026-11-21 09:00:00.000" }),
  ]);
}, 240_000);

afterAll(async () => {
  if (!ch) return;
  await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await ch.command({ query: `DROP TABLE IF EXISTS ${source}.${KEY_MAP}` });
  await deleteMigratedTenantRows({
    client: ch,
    tenantId: TENANT,
    tables: SOURCES.map((table) => `${source}.${table}`),
  });
});

describe("given a project holding a kept, an archived, a restored and a deleted trace", () => {
  /** @scenario "LangWatch SQL leaves out an archived trace and answers it again once restored" */
  it("reads only the kept and the restored trace from the traces, spans and evaluations views", async () => {
    for (const view of ["traces", "spans", "evaluations"]) {
      expect(await traceIdsIn(view), view).toEqual([KEPT, RESTORED].toSorted());
    }
  });

  /** @scenario "LangWatch SQL spend totals keep an archived trace's cost without naming the trace" */
  it("sums the archived trace's request cost while its row names no trace", async () => {
    const result = await ch.query({
      query:
        `SELECT toString(sum(CostNanoUSD)) AS cost, arraySort(groupArray(TraceId)) AS traces ` +
        `FROM ${database}.gateway_request_spend WHERE TenantId = {tenant:String}`,
      query_params: { tenant: TENANT },
      format: "JSONEachRow",
    });
    const [spend] = await result.json<{ cost: string; traces: string[] }>();

    expect(Number(spend?.cost)).toBe(KEPT_COST_NANO_USD + ARCHIVED_COST_NANO_USD);
    expect(spend?.traces).toEqual(["", KEPT]);
  });

  /** @scenario "The logs view leaves out a removed trace's log records" */
  it("reads the kept trace's log record and the one with no trace from the logs view", async () => {
    const logs = await rowsOf<{ id: string }>(
      `SELECT EventName AS id FROM ${database}.logs WHERE TenantId = {tenant:String} ORDER BY id`,
    );

    expect(logs.map(({ id }) => id)).toEqual(["kept", "no-trace"]);
  });

  /** @scenario "The simulations view leaves out a run of a removed trace" */
  it("leaves the run of an archived trace out of the simulations view", async () => {
    const runs = await rowsOf<{ id: string }>(
      `SELECT ScenarioRunId AS id FROM ${database}.simulations WHERE TenantId = {tenant:String} ORDER BY id`,
    );

    expect(runs.map(({ id }) => id)).toEqual(["kept-run", "no-trace-run"]);
  });

  /** @scenario "A coding session stays and stops naming its removed traces" */
  it("keeps the coding session and leaves the archived trace out of its TraceIds", async () => {
    const sessions = await rowsOf<{ TraceIds: string[] }>(
      `SELECT TraceIds FROM ${database}.coding_sessions WHERE TenantId = {tenant:String}`,
    );

    expect(sessions).toEqual([{ TraceIds: [KEPT] }]);
  });

  /** @scenario "A view over PostgreSQL leaves out a removed trace's rows" */
  it("reads only the kept trace's annotation from the annotations view", async () => {
    const annotations = await rowsOf<{ Comment: string }>(
      `SELECT Comment FROM ${database}.annotations WHERE TenantId = {tenant:String}`,
    );

    expect(annotations).toEqual([{ Comment: `about ${KEPT}` }]);
  });

  /** @scenario "Governance spend keeps a deleted trace's cost without naming the trace" */
  it("sums the deleted trace's governance spend while its row names no trace", async () => {
    const [spend] = await rowsOf<{ cost: number; traces: string[] }>(
      `SELECT sum(SpendUsd) AS cost, arraySort(groupArray(TraceId)) AS traces ` +
        `FROM ${database}.governance_hourly_kpis WHERE TenantId = {tenant:String}`,
    );

    expect(spend?.cost).toBeCloseTo(0.65);
    expect(spend?.traces).toEqual(["", KEPT]);
  });

  describe("when the archived trace is restored", () => {
    /** @scenario "LangWatch SQL leaves out an archived trace and answers it again once restored" */
    it("reads it again from every view, while the deleted trace stays out", async () => {
      await insertRemovals([
        removal({ traceId: ARCHIVED, state: "restored", at: "2026-11-22 09:00:00.000" }),
      ]);

      for (const view of ["traces", "spans", "evaluations"]) {
        expect(await traceIdsIn(view), view).toEqual([ARCHIVED, KEPT, RESTORED].toSorted());
      }
      expect(
        await rowsOf(
          `SELECT TraceIds FROM ${database}.coding_sessions WHERE TenantId = {tenant:String}`,
        ),
      ).toEqual([{ TraceIds: [KEPT, ARCHIVED] }]);
    });
  });
});
