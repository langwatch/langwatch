/**
 * @vitest-environment node
 * Each tasks#1125 cost query counts a two-row trace (ADR-082) by its first row: price and period.
 * @see specs/lwql/stock-widgets-on-trace-metrics.feature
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
// cost-verdict/month reads the month so far, the last 7 days and how many days had traces, by
// the server's clock: the current UTC hour keeps every recent row inside each and on one day.
const HOUR_START = Math.floor(Date.now() / HOUR) * HOUR;
const PERIOD_END = HOUR_START + HOUR;
const PERIOD_START = PERIOD_END - 2 * DAY;
/** A time `share` of the way through the current hour: a minute bucket of its own per share. */
const recent = (share: number) => HOUR_START + Math.floor(share * HOUR);

const at = (time: number) => new Date(time).toISOString().slice(0, 19).replace("T", " ");
const PARAMETERS = {
  dashboard_context_period_start: at(PERIOD_START),
  dashboard_context_period_end: at(PERIOD_END),
  dashboard_context_granularity_seconds: 60,
  dashboard_context_timezone: "UTC",
  dashboard_context_sources: ["application"],
};

type Row = {
  trace: string;
  time: number;
  version: string;
  cost: number | null;
  conversation?: string;
};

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
const OTHERS = [BEFORE_RELEASE, RELEASE, OTHER];
const TWICE: Row = { trace: "twice", time: recent(0.2), version: "v2", cost: 0.5 };
/** TWICE's second row: a pre-freeze write whose OccurredAt moved, to another bucket and price. */
const TWICE_MOVED: Row = { ...TWICE, time: recent(0.6), cost: 2 };
/** A trace whose first row is in the period before the page period and whose second is in it. */
const EARLY: Row = { trace: "early", time: PERIOD_START - HOUR, version: "v1", cost: 0.0625 };
const EARLY_MOVED: Row = { ...EARLY, time: recent(0.8), cost: 4 };
/** A trace whose first row has no price and whose second row has one. */
const UNPRICED: Row = { trace: "unpriced", time: recent(0.3), version: "v2", cost: null };
const UNPRICED_MOVED: Row = { ...UNPRICED, time: recent(0.7), cost: 8 };

/** The month's start, as the server's UTC clock reads `toStartOfMonth(now())`. */
const NOW_UTC = new Date(HOUR_START);
const MONTH_START = Date.UTC(NOW_UTC.getUTCFullYear(), NOW_UTC.getUTCMonth());
/** cost-verdict/month's columns, each with a trace that began before its window. */
const BEFORE_MONTH_WINDOWS = [
  {
    column: "month_to_date",
    first: { trace: "last_month", time: MONTH_START - HOUR, version: "v2", cost: 16 },
  },
  {
    column: "last_7_days",
    first: { trace: "last_week", time: HOUR_START - 8 * DAY, version: "v2", cost: 16 },
  },
].map(({ column, first }) => ({
  column,
  first,
  second: { ...first, time: recent(0.9), cost: 32 },
}));
/**
 * ship-rollout/traffic's change is RELEASE, so its before window runs from 7 days before it, as
 * long as the after window, which ends at the period's end. ROLLOUT_EDGE begins half that length
 * before it, inside the lookup, and moved into it; v1, so the change stays RELEASE.
 */
const AFTER_LENGTH = PERIOD_END - RELEASE.time;
const BEFORE_START = RELEASE.time - 7 * DAY;
const ROLLOUT_EDGE: Row = {
  trace: "rollout_edge",
  time: BEFORE_START - AFTER_LENGTH / 2,
  version: "v1",
  cost: 16,
};
const ROLLOUT_EDGE_MOVED: Row = {
  ...ROLLOUT_EDGE,
  time: BEFORE_START + AFTER_LENGTH / 2,
  cost: 32,
};

/** The cost queries over the page period, and those that also read the period before it. */
const OVER_PAGE_PERIOD = COST_COUNTED_ONCE.filter(
  (label) => label !== "cost-verdict/month" && label !== "ship-rollout/traffic",
);
const OVER_BOTH_PERIODS = ["ck-kpis/spend", "ck-status/main", "cost-verdict/spend"];
const OVER_PERIOD_ONLY = OVER_PAGE_PERIOD.filter((label) => !OVER_BOTH_PERIODS.includes(label));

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

  /** The query's rows over `rows`, as the server returns them. */
  async function readOver({ label, rows }: { label: string; rows: readonly Row[] }) {
    const sql = STOCK.get(label);
    if (!sql) throw new Error(`no stock query ${label}`);
    await seed(rows);
    const result = await client.query({
      query: sql,
      query_params: PARAMETERS,
      format: "JSONEachRow",
    });
    return result.json<Record<string, unknown>>();
  }

  /** The query's rows over `rows`, in a stable order. */
  async function rowsOver({ label, rows }: { label: string; rows: readonly Row[] }) {
    const read = await readOver({ label, rows });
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
  it.each(COST_COUNTED_ONCE)(
    "%s keeps the trace's first row, at its cost and time",
    async (label) => {
      const without = await rowsOver({ label, rows: OTHERS });
      const firstOnly = await rowsOver({ label, rows: [...OTHERS, TWICE] });
      const secondOnly = await rowsOver({ label, rows: [...OTHERS, TWICE_MOVED] });
      const twoRows = await rowsOver({ label, rows: [...OTHERS, TWICE, TWICE_MOVED] });

      expect(firstOnly, "the trace adds to the query's rows").not.toBe(without);
      expect(secondOnly, "the second row alone reads otherwise").not.toBe(firstOnly);
      expect(twoRows).toBe(firstOnly);
    },
  );

  describe("when a trace's first row is in the previous period and its second in the period", () => {
    /** @scenario "A trace that began in the period before counts there in every stock cost widget" */
    it.each(OVER_BOTH_PERIODS)("%s counts it in the previous period", async (label) => {
      const without = await rowsOver({ label, rows: OTHERS });
      const firstOnly = await rowsOver({ label, rows: [...OTHERS, EARLY] });
      const twoRows = await rowsOver({ label, rows: [...OTHERS, EARLY, EARLY_MOVED] });

      expect(firstOnly, "the previous period counts the trace").not.toBe(without);
      expect(twoRows).toBe(firstOnly);
    });

    /** @scenario "A trace that began in the period before counts there in every stock cost widget" */
    it.each(OVER_PERIOD_ONLY)("%s leaves it out of the period", async (label) => {
      const without = await rowsOver({ label, rows: OTHERS });
      const secondOnly = await rowsOver({ label, rows: [...OTHERS, EARLY_MOVED] });
      const twoRows = await rowsOver({ label, rows: [...OTHERS, EARLY, EARLY_MOVED] });

      expect(secondOnly, "the second row alone counts in the period").not.toBe(without);
      expect(twoRows).toBe(without);
    });
  });

  /** @scenario "A trace whose first row has no price stays unpriced in every stock cost widget" */
  it.each(COST_COUNTED_ONCE)("%s keeps a first row's missing price", async (label) => {
    const firstOnly = await rowsOver({ label, rows: [...OTHERS, UNPRICED] });
    const secondOnly = await rowsOver({ label, rows: [...OTHERS, UNPRICED_MOVED] });
    const twoRows = await rowsOver({ label, rows: [...OTHERS, UNPRICED, UNPRICED_MOVED] });

    expect(secondOnly, "the second row's price reads otherwise").not.toBe(firstOnly);
    expect(twoRows).toBe(firstOnly);
  });

  describe("when a trace's first row is before a fixed window and its second row inside it", () => {
    /** @scenario "A trace that began before cost-verdict/month's or ship-rollout/traffic's window stays out of it" */
    it.each(BEFORE_MONTH_WINDOWS)(
      "cost-verdict/month leaves it out of $column",
      async ({ column, first, second }) => {
        const label = "cost-verdict/month";
        const columnOver = async (rows: readonly Row[]) =>
          (await readOver({ label, rows })).map((row) => row[column]);
        const without = await columnOver(OTHERS);
        const secondOnly = await columnOver([...OTHERS, second]);
        const twoRows = await columnOver([...OTHERS, first, second]);

        expect(secondOnly, "the second row alone counts in the window").not.toEqual(without);
        expect(twoRows).toEqual(without);
      },
    );

    /** @scenario "A trace that began before cost-verdict/month's or ship-rollout/traffic's window stays out of it" */
    it("ship-rollout/traffic leaves it out of the before window", async () => {
      const label = "ship-rollout/traffic";
      const without = await rowsOver({ label, rows: OTHERS });
      const secondOnly = await rowsOver({ label, rows: [...OTHERS, ROLLOUT_EDGE_MOVED] });
      const twoRows = await rowsOver({
        label,
        rows: [...OTHERS, ROLLOUT_EDGE, ROLLOUT_EDGE_MOVED],
      });

      expect(secondOnly, "the second row alone counts in the before window").not.toBe(without);
      expect(twoRows).toBe(without);
    });
  });
});
