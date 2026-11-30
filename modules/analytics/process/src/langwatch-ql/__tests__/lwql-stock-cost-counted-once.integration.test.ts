/**
 * @vitest-environment node
 * A trace with two trace_metrics rows (its anchor moved, ADR-082) adds its cost once to each
 * stock cost query of tasks#1125. @see specs/lwql/stock-widgets-on-trace-metrics.feature
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { COST_COUNTED_ONCE } from "./stock-cost-counted-once.ts";

const url =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const DATABASE = `lwql_cost_counted_once_${process.pid}`;
const VIEWS = ["trace_metrics", "evaluation_metrics", "span_metrics", "prompt_versions"];

const STOCK = new Map(
  (
    JSON.parse(
      readFileSync(
        fileURLToPath(new URL("./fixtures/stock-widget-queries.json", import.meta.url)),
        "utf8",
      ),
    ) as { label: string; sql: string }[]
  ).map((query) => [query.label, query.sql]),
);

const TENANT = "project_cost_counted_once";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const PERIOD_END = Math.ceil(NOW / HOUR) * HOUR;
const PERIOD_START = PERIOD_END - 2 * DAY;
// cost-verdict/month reads the month so far, the last 7 days and how many days had traces, by
// the server's clock: one UTC day keeps every row inside each and on one day.
const RECENT_START = Math.max(NOW - HOUR, Math.floor(NOW / DAY) * DAY);
/** A time `share` of the way from RECENT_START to now: inside every window the queries read. */
const recent = (share: number) => RECENT_START + Math.floor(share * (NOW - RECENT_START));

const at = (time: number) => new Date(time).toISOString().slice(0, 19).replace("T", " ");
const PARAMETERS = {
  dashboard_context_period_start: at(PERIOD_START),
  dashboard_context_period_end: at(PERIOD_END),
  dashboard_context_granularity_seconds: 60,
  dashboard_context_sources: ["application"],
};

type Row = { trace: string; time: number; version: string; cost: number; conversation?: string };

/** v1 before the period, then v2 from the first recent trace: ship-rollout's change is v2. */
const BEFORE_RELEASE: Row = { trace: "v1", time: PERIOD_START - 3 * DAY, version: "v1", cost: 1 };
const RELEASE: Row = { trace: "release", time: recent(0.1), version: "v2", cost: 0.25 };
const OTHER: Row = {
  trace: "other",
  time: recent(0.4),
  version: "v2",
  cost: 0.125,
  conversation: "conversation_1",
};
const TWICE: Row = { trace: "twice", time: recent(0.2), version: "v2", cost: 0.5 };
/** TWICE's second row: a write from before the anchor froze, whose OccurredAt later moved. */
const TWICE_MOVED: Row = { ...TWICE, time: recent(0.6) };

function traceMetricsRow(row: Row): Record<string, unknown> {
  return {
    TenantId: TENANT,
    TraceId: row.trace,
    OccurredAt: at(row.time),
    UpdatedAt: at(row.time),
    TraceName: row.trace,
    Origin: "application",
    Source: "application",
    ConversationId: row.conversation ?? null,
    Models: ["gpt-5"],
    AppVersion: row.version,
    TotalCost: row.cost,
    PromptTokens: 10,
    CompletionTokens: 5,
    UnpricedSpanCount: 0,
    TotalDurationMs: 1000,
    HasError: false,
  };
}

describe.skipIf(!url)("given application traces, one of them with two trace_metrics rows", () => {
  let admin: ClickHouseClient;
  let client: ClickHouseClient;

  async function seed(rows: readonly Row[]): Promise<void> {
    await client.command({ query: `TRUNCATE TABLE ${DATABASE}.trace_metrics` });
    await client.insert({
      table: `${DATABASE}.trace_metrics`,
      values: rows.map(traceMetricsRow),
      format: "JSONEachRow",
      clickhouse_settings: { input_format_skip_unknown_fields: 1 },
    });
  }

  /** The query's rows over `rows`, in a stable order. */
  async function rowsOver({ label, rows }: { label: string; rows: readonly Row[] }) {
    const sql = STOCK.get(label);
    if (!sql) throw new Error(`no stock query ${label}`);
    await seed(rows);
    const result = await client.query({
      query: sql,
      query_params: PARAMETERS,
      format: "JSONEachRow",
    });
    const read = await result.json<Record<string, unknown>>();
    return JSON.stringify(read.map((row) => JSON.stringify(row)).toSorted());
  }

  beforeAll(async () => {
    admin = createClient({ url });
    await admin.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await admin.command({ query: `CREATE DATABASE ${DATABASE}` });
    const onDatabase = new URL(String(url));
    onDatabase.pathname = `/${DATABASE}`;
    client = createClient({ url: onDatabase.toString() });

    for (const name of VIEWS) {
      const view = LWQL_VIEW_CATALOG.find((candidate) => candidate.name === name);
      if (!view) throw new Error(`the catalogue lacks "${name}"`);
      const columns = view.columns.map((column) => `\`${column.name}\` ${column.type}`);
      await client.command({
        query: `CREATE TABLE ${DATABASE}.${name} (${columns.join(", ")}) ENGINE = Memory`,
      });
    }
  });

  afterAll(async () => {
    await admin?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
    await admin?.close();
  });

  /** @scenario "A trace with two trace_metrics rows counts its cost once in every stock cost widget" */
  it.each(COST_COUNTED_ONCE)("%s counts the trace's cost once", async (label) => {
    const others = [BEFORE_RELEASE, RELEASE, OTHER];
    const without = await rowsOver({ label, rows: others });
    const once = await rowsOver({ label, rows: [...others, TWICE] });
    const twoRows = await rowsOver({ label, rows: [...others, TWICE, TWICE_MOVED] });

    expect(once, "the trace adds to the query's rows").not.toBe(without);
    expect(twoRows).toBe(once);
  });
});
