/**
 * @vitest-environment node
 * The spend comparison returns main's rows (analytics ADR-009); the checks keep to their windows.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import {
  expectRestrictedIdentity,
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
  TENANT_A,
} from "./lwql-clickhouse-harness.ts";
import { provisionSpendChecksViews, SPEND_CHECKS_VIEWS } from "./spend-checks-widgets-seed.ts";
import { stockQueryForms } from "./stock-widgets-measurement.ts";

const LISTS = [{ list: ["application"] }, { list: ["langy"] }, { list: ["application", "langy"] }];

const SPEND = "ck-kpis/spend";
const CHECKS = "ship-rollout/checks";
/** The same SQL as ck-kpis/spend, on the Running costs board. */
const COST_VERDICT_SPEND = "cost-verdict/spend";
const SPEND_LABELS = [SPEND, COST_VERDICT_SPEND] as const;
type SpendLabel = (typeof SPEND_LABELS)[number];

/** Main's SQL, frozen before the rewrite; never the fixture the catalogue regenerates. */
const sqlOf = stockQueryForms({
  baseline: "stock-widget-queries.spend-checks-baseline.json",
  labels: SPEND_LABELS,
  catalogueOnly: [CHECKS],
});

const TENANT = TENANT_A.tenantId;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PERIOD_END = Math.floor(Date.now() / DAY) * DAY;
const PERIOD_START = PERIOD_END - 7 * DAY;
const weekStart = (weeksBack: number) => PERIOD_START - weeksBack * 7 * DAY;

/** A DateTime literal with no fraction, which a `DateTime` parameter and column both parse. */
const at = (time: number) => new Date(time).toISOString().slice(0, 19).replace("T", " ");

/** A week's board parameters, `weeksBack` weeks before the spend week. */
const weekParameters = (weeksBack: number) => ({
  dashboard_context_period_start: at(weekStart(weeksBack)),
  dashboard_context_period_end: at(weekStart(weeksBack) + 7 * DAY),
  dashboard_context_granularity_seconds: 86_400,
  dashboard_context_timezone: "UTC",
});
/** Conversations in this week and the one before it. */
const SPEND_WEEK = 0;
/** A release four days in: its before window starts 3 days before the week. */
const RELEASE_WEEK = 2;
/** A release an hour in: its before window starts an hour after the week's start less 7 days. */
const EDGE_WEEK = 4;
/** Nothing is seeded here, nor in the week before nor the 30 days the release lookup reads. */
const EMPTY_WEEK = 8;
const WEEKS = [SPEND_WEEK, RELEASE_WEEK, EDGE_WEEK, EMPTY_WEEK];

type TraceRow = {
  trace: string;
  time: number;
  origin?: "application" | "langy";
  conversation?: string;
  topic?: string;
  version?: string;
  /** Dyadic, so any summing order gives the same float; null is an unpriced trace. */
  cost?: number | null;
};
type EvaluationRow = {
  id: string;
  trace: string;
  time: number;
  passed: boolean | null;
  origin?: "application" | "langy";
  cost?: number | null;
};

const S = weekStart(SPEND_WEEK);
const R = weekStart(RELEASE_WEEK);
const E = weekStart(EDGE_WEEK);

/**
 * spanning has a trace in each period; pair two in the week, and a Langy trace too; moved's first
 * row is in the week before, its second in the week; too-old is before both periods.
 */
const SPEND_TRACES: TraceRow[] = [
  { trace: "spanning-before", time: S - 3 * DAY, conversation: "spanning", cost: 0.25 },
  { trace: "spanning-now", time: S + 2 * DAY, conversation: "spanning", cost: 0.5 },
  { trace: "pair-a", time: S + DAY, conversation: "pair", cost: 0.125 },
  { trace: "pair-b", time: S + 3 * DAY, conversation: "pair", cost: null },
  { trace: "solo-now", time: S + 4 * DAY, cost: 0.25 },
  { trace: "solo-before", time: S - 5 * DAY, cost: 1 },
  { trace: "moved", time: S - DAY, conversation: "moved-first", cost: 2 },
  { trace: "moved", time: S + 5 * DAY, conversation: "moved-later", cost: 4 },
  { trace: "too-old", time: S - 9 * DAY, conversation: "spanning", cost: 8 },
  { trace: "langy-now", time: S + 2.5 * DAY, origin: "langy", conversation: "pair", cost: 0.25 },
  { trace: "langy-before", time: S - 2 * DAY, origin: "langy", cost: null },
];
const SPEND_EVALUATIONS: EvaluationRow[] = [
  { id: "cost-now", trace: "spanning-now", time: S + 2 * DAY + HOUR, passed: true, cost: 0.125 },
  {
    id: "cost-before",
    trace: "solo-before",
    time: S - 5 * DAY + HOUR,
    passed: false,
    cost: 0.0625,
  },
  {
    id: "cost-langy",
    trace: "langy-now",
    time: S + 2.5 * DAY + HOUR,
    origin: "langy",
    passed: true,
    cost: 0.25,
  },
];

/**
 * v2 ships 4 days into the release week. dup has a row in each window, so its one check counts in
 * both; early is before the before window; ghost's check has no trace row; r-b1's early check is
 * before before_start.
 */
const RELEASE_TRACES: TraceRow[] = [
  { trace: "r-early", time: R - 5 * DAY, version: "v1", topic: "t1" },
  { trace: "r-b1", time: R - 2 * DAY, version: "v1", topic: "t1" },
  { trace: "r-b2", time: R - DAY, version: "v1" },
  { trace: "r-b4", time: R - 2.5 * DAY, version: "v1", topic: "t2", origin: "langy" },
  { trace: "r-dup", time: R - 1.5 * DAY, version: "v1", topic: "t1" },
  { trace: "r-dup", time: R + 4.5 * DAY, version: "v2", topic: "t2" },
  { trace: "r-a1", time: R + 4 * DAY, version: "v2", topic: "t1" },
  { trace: "r-a2", time: R + 5 * DAY, version: "v2", topic: "t2" },
  { trace: "r-a3", time: R + 6 * DAY, version: "v2", topic: "t1", origin: "langy" },
  { trace: "r-quiet", time: R + 5.5 * DAY, version: "v2", topic: "t1" },
];
const RELEASE_EVALUATIONS: EvaluationRow[] = [
  { id: "r-early-1", trace: "r-early", time: R - 5 * DAY + HOUR, passed: true },
  { id: "r-b1-1", trace: "r-b1", time: R - 2 * DAY + HOUR, passed: true },
  { id: "r-b1-2", trace: "r-b1", time: R - 2 * DAY + HOUR, passed: false },
  { id: "r-b1-3", trace: "r-b1", time: R - 2 * DAY + HOUR, passed: null },
  { id: "r-b1-early", trace: "r-b1", time: R - 3.5 * DAY, passed: true },
  { id: "r-b2-1", trace: "r-b2", time: R - DAY + HOUR, passed: true },
  { id: "r-b4-1", trace: "r-b4", time: R - 2.5 * DAY + HOUR, passed: false, origin: "langy" },
  { id: "r-dup-1", trace: "r-dup", time: R + 4.6 * DAY, passed: true },
  { id: "r-a1-1", trace: "r-a1", time: R + 4 * DAY + HOUR, passed: true },
  { id: "r-a1-2", trace: "r-a1", time: R + 4 * DAY + HOUR, passed: false },
  { id: "r-a2-1", trace: "r-a2", time: R + 5 * DAY + HOUR, passed: true },
  { id: "r-a3-1", trace: "r-a3", time: R + 6 * DAY + HOUR, passed: true, origin: "langy" },
  { id: "ghost-1", trace: "ghost", time: R + 5 * DAY, passed: true },
];

/**
 * e2 ships an hour into the edge week, so before_start is the week's start less 7 days plus an
 * hour: e-b1's check is kept just after it, e-b2's dropped just before it, inside both bounds.
 */
const EDGE_TRACES: TraceRow[] = [
  { trace: "e-b1", time: E - 7 * DAY + 1.5 * HOUR, version: "e1", topic: "t1" },
  { trace: "e-b2", time: E - 7 * DAY + 3 * HOUR, version: "e1", topic: "t2" },
  { trace: "e-a1", time: E + HOUR, version: "e2", topic: "t1" },
];
const EDGE_EVALUATIONS: EvaluationRow[] = [
  { id: "e-b1-1", trace: "e-b1", time: E - 7 * DAY + 2 * HOUR, passed: true },
  { id: "e-b2-1", trace: "e-b2", time: E - 7 * DAY + 0.5 * HOUR, passed: false },
  { id: "e-a1-1", trace: "e-a1", time: E + 1.5 * HOUR, passed: false },
];

const TRACES = [...SPEND_TRACES, ...RELEASE_TRACES, ...EDGE_TRACES];
const EVALUATIONS = [...SPEND_EVALUATIONS, ...RELEASE_EVALUATIONS, ...EDGE_EVALUATIONS];

function traceAnalyticsRow(row: TraceRow): Record<string, unknown> {
  const origin = row.origin ?? "application";
  return {
    TenantId: TENANT,
    TraceId: row.trace,
    Version: "1",
    OccurredAt: at(row.time),
    CreatedAt: at(row.time),
    UpdatedAt: at(row.time),
    TraceName: row.trace,
    Origin: origin,
    Attributes: { "langwatch.origin": origin },
    ConversationId: row.conversation ?? null,
    TopicId: row.topic ?? null,
    AppVersion: row.version ?? "",
    TotalCost: row.cost === undefined ? 0.5 : row.cost,
  };
}

function evaluationAnalyticsRow(row: EvaluationRow): Record<string, unknown> {
  return {
    TenantId: TENANT,
    EvaluationId: row.id,
    Version: "1",
    OccurredAt: at(row.time),
    CreatedAt: at(row.time),
    UpdatedAt: at(row.time),
    EvaluatorType: "llm",
    EvaluatorName: "Helpfulness",
    Status: "processed",
    IsGuardrail: false,
    Passed: row.passed,
    TraceId: row.trace,
    Origin: row.origin ?? "application",
    TotalCost: row.cost ?? null,
  };
}

describe("given conversations across two periods and releases with checks around them", () => {
  let harness: LangWatchQLClickHouseHarness;
  let client: ClickHouseClient;

  /** The query's one row as JSON, floored as the service sends it, or its error. */
  async function run({
    sql,
    list,
    weeksBack,
  }: {
    sql: string;
    list: readonly string[];
    weeksBack: number;
  }): Promise<{ rows?: string; error?: string }> {
    try {
      const result = await client.query({
        query: floorLangWatchQLDedup({
          sql,
          database: harness.names.database,
          views: SPEND_CHECKS_VIEWS,
        }),
        query_params: { ...weekParameters(weeksBack), dashboard_context_sources: list },
        format: "JSONEachRow",
      });
      return { rows: JSON.stringify(await result.json<Record<string, unknown>>()) };
    } catch (error) {
      return { error: error instanceof Error ? error.message.slice(0, 600) : String(error) };
    }
  }

  /** `label`'s rows in both forms over a week, compared; returns the catalogue's one row. */
  async function expectMainRow({
    label,
    list,
    weeksBack,
  }: {
    label: SpendLabel;
    list: readonly string[];
    weeksBack: number;
  }): Promise<Record<string, unknown>> {
    const now = await run({ sql: sqlOf({ label, form: "catalogue" }), list, weeksBack });
    const before = await run({ sql: sqlOf({ label, form: "main" }), list, weeksBack });
    const context = `${label} under ${list.join()}, ${weeksBack} weeks back`;
    expect(now.error, `${context} now`).toBeUndefined();
    expect(before.error, `${context} before`).toBeUndefined();
    expect(now.rows, context).toBe(before.rows);
    const rows = JSON.parse(now.rows ?? "[]") as Record<string, unknown>[];
    expect(rows, context).toHaveLength(1);
    return rows[0] ?? {};
  }

  /** The rollout checks' one row over a week. */
  async function checksRow({
    list,
    weeksBack,
  }: {
    list: readonly string[];
    weeksBack: number;
  }): Promise<Record<string, unknown>> {
    const sql = sqlOf({ label: CHECKS, form: "catalogue" });
    const { rows, error } = await run({ sql, list, weeksBack });
    expect(error).toBeUndefined();
    const parsed = JSON.parse(rows ?? "[]") as Record<string, unknown>[];
    expect(parsed).toHaveLength(1);
    return parsed[0] ?? {};
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "stock-widgets-spend-checks-rows",
      facts: "migrated",
    });
    await provisionSpendChecksViews({ harness });
    const facts = harness.factDatabase;
    const inserts: [string, Record<string, unknown>[]][] = [
      ["trace_analytics", TRACES.map(traceAnalyticsRow)],
      ["evaluation_analytics", EVALUATIONS.map(evaluationAnalyticsRow)],
    ];
    for (const [table, values] of inserts) {
      await harness.admin.insert({ table: `${facts}.${table}`, format: "JSONEachRow", values });
    }
    client = createClient({
      ...harness.restrictedConnection(),
      database: harness.names.database,
      clickhouse_settings: { [harness.names.tenantSetting]: harness.tenantA.keyHash },
    });
    await expectRestrictedIdentity({ client, names: harness.names });
  }, 600_000);

  afterAll(async () => {
    await client?.close();
    await harness?.stop();
  });

  /** @scenario "The spend comparison returns main's rows" */
  it.each(LISTS.flatMap(({ list }) => WEEKS.map((weeksBack) => ({ list, weeksBack }))))(
    "returns main's row for each spend query under $list, $weeksBack weeks back",
    async ({ list, weeksBack }) => {
      for (const label of SPEND_LABELS) await expectMainRow({ label, list, weeksBack });
    },
  );

  /** @scenario "The spend comparison returns main's rows" */
  it("counts a conversation in each period it has a trace in, a moved trace by its first row", async () => {
    const application = await expectMainRow({
      label: SPEND,
      list: ["application"],
      weeksBack: SPEND_WEEK,
    });
    // Now: spanning, pair and solo-now; before: spanning, solo-before and moved's first row.
    expect(application).toMatchObject({ cost: 1, cost_prev: 3.3125 });
    expect(Number(application.conversations)).toBe(3);
    expect(Number(application.conversations_prev)).toBe(3);

    // pair's Langy trace joins the same conversation, which still counts once.
    const both = await expectMainRow({
      label: SPEND,
      list: ["application", "langy"],
      weeksBack: SPEND_WEEK,
    });
    expect(Number(both.conversations)).toBe(3);
    expect(Number(both.conversations_prev)).toBe(4);
  });

  /** @scenario "The spend comparison returns main's rows" */
  it.each(LISTS)("returns no conversations over an empty week under $list", async ({ list }) => {
    const spend = await expectMainRow({ label: SPEND, list, weeksBack: EMPTY_WEEK });
    expect(Number(spend.conversations)).toBe(0);
    expect(Number(spend.conversations_prev)).toBe(0);
    expect(spend.cost).toBeNull();
  });

  /** @scenario "The rollout checks keep to the windows around the newest change" */
  it("counts dup's one check on each of its trace rows, and Langy's only when listed", async () => {
    const application = await checksRow({ list: ["application"], weeksBack: RELEASE_WEEK });
    // Before: r-b1's two scored checks, r-b2's and dup's; after: r-a1's two, r-a2's and dup's.
    expect(Number(application.before_checks)).toBe(4);
    expect(Number(application.after_checks)).toBe(4);
    expect(application).toMatchObject({
      before_rate: 0.75,
      after_rate: 0.75,
      after_even_rate: 0.5,
    });

    // Langy adds r-b4's failed check before and r-a3's passed one after.
    const both = await checksRow({ list: ["application", "langy"], weeksBack: RELEASE_WEEK });
    expect(Number(both.before_checks)).toBe(5);
    expect(Number(both.after_checks)).toBe(5);
    expect(both).toMatchObject({ before_rate: 0.6, after_rate: 0.8 });
  });

  /** @scenario "The rollout checks keep to the windows around the newest change" */
  it("keeps the check just after before_start and drops the one just before it", async () => {
    const row = await checksRow({ list: ["application"], weeksBack: EDGE_WEEK });
    expect(Number(row.before_checks)).toBe(1);
    expect(Number(row.after_checks)).toBe(1);
    expect(row).toMatchObject({ before_rate: 1, after_rate: 0 });
  });

  /** @scenario "The rollout checks keep to the windows around the newest change" */
  it.each(LISTS)("returns no checks over an empty week under $list", async ({ list }) => {
    const row = await checksRow({ list, weeksBack: EMPTY_WEEK });
    expect(Number(row.before_checks)).toBe(0);
    expect(row.before_rate).toBeNull();
  });
});
