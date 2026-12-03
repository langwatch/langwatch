/**
 * ADR-217 §4: the LangWatchQL views over trace-bearing tables leave out a trace whose latest
 * removal is not a restore, and spend views keep its cost, over the shipped migrations.
 * Spec: modules/trace/specs/trace-removal.feature
 * @vitest-environment node
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../__tests__/migrated-clickhouse.harness.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { pickLwqlViewByName } from "../../rules/lwql-view-catalog.rules.ts";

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
];
const VIEWS = ["traces", "spans", "evaluations", "gateway_request_spend"];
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
  const setup = LangWatchQLViewProvisioningService.create().setupStatements({
    names: {
      database,
      restrictedUser: "unused",
      settingsProfile: "unused",
      keyMapTable: "unused",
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

  describe("when the archived trace is restored", () => {
    /** @scenario "LangWatch SQL leaves out an archived trace and answers it again once restored" */
    it("reads it again from every view, while the deleted trace stays out", async () => {
      await insertRemovals([
        removal({ traceId: ARCHIVED, state: "restored", at: "2026-11-22 09:00:00.000" }),
      ]);

      for (const view of ["traces", "spans", "evaluations"]) {
        expect(await traceIdsIn(view), view).toEqual([ARCHIVED, KEPT, RESTORED].toSorted());
      }
    });
  });
});
