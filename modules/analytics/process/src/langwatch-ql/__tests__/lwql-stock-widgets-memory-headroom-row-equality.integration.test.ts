/**
 * @vitest-environment node
 * up-loops, its repeats streamed and each trace counted by a grouping, returns the rows the
 * gathered form (before ADR-009) returned: over loops and retries, a tie and an empty week.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import { LOOPS_VIEWS } from "./loops-widgets-seed.ts";
import {
  expectRestrictedIdentity,
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
} from "./lwql-clickhouse-harness.ts";
import { stockQueryForms } from "./stock-widgets-measurement.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();

const LISTS = [{ list: ["application"] }, { list: ["langy"] }, { list: ["application", "langy"] }];

const LABELS = ["up-loops/daily", "up-loops/steps"] as const;
type Label = (typeof LABELS)[number];
const STEPS = "up-loops/steps";
const REPEATED = "up-loops/repeated";
const TOTALS = "up-loops/totals";

/** The gathered form's SQL, frozen from main just before ADR-009; never the regenerated fixture. */
const sqlOf = stockQueryForms({
  baseline: "stock-widget-queries.memory-headroom-baseline.json",
  labels: LABELS,
  catalogueOnly: [REPEATED, TOTALS],
});

/**
 * Repeated traces in the week's traffic, and daily summed. Application: app1-5, 7, 8: 7; early and
 * orphan loop but are not traffic. Daily: app1-4, app8 loop and retry, app7 twice, app5, early and
 * orphan once: 10 + 2 + 3 = 15. Langy: langy1 loops and retries, langy2 retries: 2, 3. Both: 9, 18.
 */
const REPEATED_IN_WEEK = [
  { list: ["application"], traces: 7, summed: 15 },
  { list: ["langy"], traces: 2, summed: 3 },
  { list: ["application", "langy"], traces: 9, summed: 18 },
];

/** Main left a tie at rank 3 to chance; both forms are compared with it broken by name. */
const MAIN_ORDER = "ORDER BY traces DESC\nLIMIT 3";
const TIE_BROKEN_ORDER = "ORDER BY traces DESC, step ASC\nLIMIT 3";

const TENANT = TENANT_A.tenantId;
const DAY = 86_400_000;
const PERIOD_END = Math.floor(Date.now() / DAY) * DAY;
const PERIOD_START = PERIOD_END - 7 * DAY;

/** A DateTime literal with no fraction, which a `DateTime` parameter and column both parse. */
const at = (time: number) => new Date(time).toISOString().slice(0, 19).replace("T", " ");

/** A week's board parameters, `weeksBack` weeks before the seeded week. */
const weekParameters = (weeksBack: number) => ({
  dashboard_context_period_start: at(PERIOD_START - weeksBack * 7 * DAY),
  dashboard_context_period_end: at(PERIOD_END - weeksBack * 7 * DAY),
  dashboard_context_granularity_seconds: 86_400,
  dashboard_context_timezone: "UTC",
});
const SEEDED_WEEK = weekParameters(0);
const TIE_WEEK = weekParameters(1);
/** Only a failed call and a later one under another parent: no retry, so no rows. */
const OTHER_PARENT_WEEK = weekParameters(2);
/** Nothing is seeded here: both forms return no rows. */
const EMPTY_WEEK = weekParameters(3);

type Call = {
  name: string;
  type: "tool" | "llm";
  input?: string;
  failed?: boolean;
  /** Dyadic, so any summing order gives the same float; null is an unpriced span. */
  cost: number | null;
  /** The call's parent span, the trace's root unless given. */
  parent?: string;
};
type TraceSeed = {
  /** The tenant A reads as, unless another's, which neither form may ever show. */
  tenant?: string;
  trace: string;
  origin: "application" | "langy";
  /** Days after the seeded week's start; negative reaches into the tie week. */
  day: number;
  /** Seconds from `day` to the first call; the calls follow a minute apart. */
  from?: number;
  /** Spans only, as a trace whose trace_metrics row never landed. */
  withoutTraceRow?: true;
  calls: Call[];
};

const loop = ({ name, input, costs }: { name: string; input: string; costs: (number | null)[] }) =>
  costs.map((cost): Call => ({ name, type: "tool", input, cost }));
/** A failed call and a later one under the same parent: a retry of the failed call's step. */
const retry = ({
  name,
  type = "tool",
  next = name,
  cost = 0.25,
}: {
  name: string;
  type?: Call["type"];
  next?: string;
  cost?: number | null;
}): Call[] => [
  { name, type, failed: true, cost },
  { name: next, type, cost: 0.5 },
];

/**
 * The seeded week: search repeats in 8 traces, chat 5, lookup 3, fetch 2, write and browse 1: no
 * tie at rank 3. app7's search loop spans midnight; app8 retries and loops chat, counted once.
 * early is rooted, its trace row too, before the week; orphan has no trace row: neither is traffic.
 */
const TRACES: TraceSeed[] = [
  {
    trace: "app1",
    origin: "application",
    day: 0.25,
    calls: [
      ...loop({ name: "search", input: "q", costs: [0.5, 0.25, null] }),
      ...loop({ name: "fetch", input: "u", costs: [0.125, 0.125, 0.125] }),
      ...retry({ name: "chat", type: "llm" }),
      ...retry({ name: "lookup", cost: null }),
      ...retry({ name: "write", cost: 0.0625 }),
    ],
  },
  {
    trace: "app2",
    origin: "application",
    day: 1.25,
    calls: [
      ...loop({ name: "search", input: "q", costs: [0.25, 0.25, 0.25] }),
      ...loop({ name: "fetch", input: "u", costs: [null, 0.5, 0.5] }),
      ...retry({ name: "chat", type: "llm", next: "summarise" }),
      ...retry({ name: "lookup" }),
    ],
  },
  {
    trace: "app3",
    origin: "application",
    day: 2.25,
    calls: [
      ...loop({ name: "search", input: "q", costs: [0.125, 0.25, 0.5] }),
      ...retry({ name: "chat", type: "llm", cost: null }),
      ...retry({ name: "lookup" }),
    ],
  },
  {
    trace: "app4",
    origin: "application",
    day: 3.25,
    calls: [
      ...loop({ name: "search", input: "q", costs: [0.5, 0.5, 0.5] }),
      ...retry({ name: "chat", type: "llm" }),
    ],
  },
  {
    trace: "app5",
    origin: "application",
    day: 4.25,
    calls: loop({ name: "search", input: "q", costs: [0.25, null, null] }),
  },
  {
    trace: "app6",
    origin: "application",
    day: 5.25,
    calls: [
      ...loop({ name: "search", input: "q", costs: [0.5, 0.5] }),
      { name: "probe", type: "tool", input: "a", cost: 0.25 },
      { name: "probe", type: "tool", input: "a", cost: 0.25 },
      { name: "probe", type: "tool", input: "b", cost: 0.25 },
      { name: "chat", type: "llm", cost: 0.5 },
      { name: "chat", type: "llm", failed: true, cost: 0.5 },
    ],
  },
  {
    trace: "app7",
    origin: "application",
    day: 3,
    from: -90,
    calls: loop({ name: "search", input: "q", costs: [0.25, 0.25, 0.25] }),
  },
  {
    trace: "app7",
    origin: "application",
    day: 5.5,
    calls: loop({ name: "browse", input: "p", costs: [0.5, 0.5, null] }),
  },
  {
    trace: "app8",
    origin: "application",
    day: 2.75,
    calls: [
      { name: "chat", type: "llm", failed: true, cost: 0.25, parent: "p1" },
      { name: "chat", type: "llm", cost: 0.5, parent: "p1" },
      { name: "chat", type: "llm", failed: true, cost: 0.25, parent: "p2" },
      { name: "chat", type: "llm", cost: 0.5, parent: "p2" },
      ...loop({ name: "chat", input: "c", costs: [0.125, 0.125, 0.125] }),
    ],
  },
  {
    trace: "early",
    origin: "application",
    day: 0,
    from: 1800,
    calls: loop({ name: "search", input: "q", costs: [0.25, 0.25, 0.25] }),
  },
  {
    trace: "orphan",
    origin: "application",
    day: 6.25,
    withoutTraceRow: true,
    calls: loop({ name: "search", input: "q", costs: [0.25, 0.25, 0.25] }),
  },
  {
    trace: "langy1",
    origin: "langy",
    day: 1.75,
    calls: [
      ...loop({ name: "search", input: "q", costs: [0.25, 0.25, 0.25] }),
      ...retry({ name: "chat", type: "llm" }),
    ],
  },
  {
    trace: "langy2",
    origin: "langy",
    day: 3.75,
    calls: retry({ name: "lookup", cost: null }),
  },
  // The tie week: alpha repeats in 3 traces, beta in 2, gamma and delta in 1 each.
  {
    trace: "tie1",
    origin: "application",
    day: -6.5,
    calls: [
      ...loop({ name: "alpha", input: "x", costs: [0.25, 0.25, 0.25] }),
      ...retry({ name: "beta" }),
      ...retry({ name: "gamma" }),
    ],
  },
  {
    trace: "tie2",
    origin: "application",
    day: -5.5,
    calls: [
      ...loop({ name: "alpha", input: "x", costs: [0.5, 0.5, 0.5] }),
      ...retry({ name: "beta" }),
      ...retry({ name: "delta" }),
    ],
  },
  {
    trace: "tie3",
    origin: "application",
    day: -4.5,
    calls: loop({ name: "alpha", input: "x", costs: [0.125, 0.125, 0.125] }),
  },
  {
    trace: "parents1",
    origin: "application",
    day: -13.5,
    calls: [
      { name: "chat", type: "llm", failed: true, cost: 0.5, parent: "p1" },
      { name: "chat", type: "llm", cost: 0.5, parent: "p2" },
    ],
  },
  // Another tenant's loops, enough to rank first in the seeded week if either form let them in.
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): TraceSeed => ({
    tenant: TENANT_B.tenantId,
    trace: `other-tenant${n}`,
    origin: "application",
    day: 0.5,
    calls: loop({ name: "intruder", input: "z", costs: [0.25, 0.25, 0.25] }),
  })),
];

type SpanSeed = {
  tenant: string;
  trace: string;
  span: string;
  parent: string | null;
  call?: Call;
  start: number;
};

/** Each trace's root, an hour before its first call, and its calls a minute apart below it. */
function spansOf(seeds: readonly TraceSeed[]): SpanSeed[] {
  /** Keyed by tenant and trace, so two tenants' traces of one id keep their own roots. */
  const roots = new Map<string, SpanSeed>();
  const calls: SpanSeed[] = [];
  for (const seed of seeds) {
    const first = PERIOD_START + seed.day * DAY + (seed.from ?? 0) * 1000;
    const tenant = seed.tenant ?? TENANT;
    const key = `${tenant}/${seed.trace}`;
    const root = roots.get(key);
    if (!root || root.start > first - 3_600_000) {
      roots.set(key, {
        tenant,
        trace: seed.trace,
        span: "r",
        parent: null,
        start: first - 3_600_000,
      });
    }
    seed.calls.forEach((call, n) => {
      const span = `c${calls.length}`;
      calls.push({
        tenant,
        trace: seed.trace,
        span,
        parent: call.parent ?? "r",
        call,
        start: first + n * 60_000,
      });
    });
  }
  return [...roots.values(), ...calls];
}

/** A steps result's step names, in name order. */
const stepNames = (rows: readonly Record<string, unknown>[] = []) =>
  rows.map((row) => String(row.step)).toSorted((a, b) => a.localeCompare(b));

const SPANS = spansOf(TRACES);
const ORIGINS = new Map(
  TRACES.map((seed) => [`${seed.tenant ?? TENANT}/${seed.trace}`, seed.origin]),
);
const WITHOUT_TRACE_ROW = new Set(
  TRACES.filter((seed) => seed.withoutTraceRow).map(
    (seed) => `${seed.tenant ?? TENANT}/${seed.trace}`,
  ),
);
const hasTraceRow = (root: SpanSeed) => !WITHOUT_TRACE_ROW.has(`${root.tenant}/${root.trace}`);

function storedSpanRow(seed: SpanSeed): Record<string, unknown> {
  const { call } = seed;
  return {
    ProjectionId: `${seed.tenant}/${seed.trace}/${seed.span}`,
    TenantId: seed.tenant,
    TraceId: seed.trace,
    SpanId: seed.span,
    ParentSpanId: seed.parent,
    StartTime: at(seed.start),
    EndTime: at(seed.start + 1000),
    DurationMs: 100,
    SpanName: call?.name ?? "agent",
    SpanAttributes: {
      ...(call?.input ? { "langwatch.input": call.input } : {}),
      ...(call ? { "langwatch.span.type": call.type } : {}),
    },
    ResourceAttributes: {},
    StatusCode: call?.failed ? 2 : 1,
    Cost: call ? call.cost : 0.5,
    CreatedAt: at(seed.start),
    UpdatedAt: at(seed.start),
  };
}

/** The `span_analytics` row the trace module's span projection writes for `seed`. */
function spanAnalyticsRow(seed: SpanSeed): Record<string, unknown> {
  const { call } = seed;
  return {
    TenantId: seed.tenant,
    TraceId: seed.trace,
    SpanId: seed.span,
    ParentSpanId: seed.parent,
    StartTime: at(seed.start),
    EndTime: at(seed.start + 1000),
    DurationMs: 100,
    SpanName: call?.name ?? "agent",
    SpanKind: 0,
    StatusCode: call?.failed ? 2 : 1,
    Cost: call ? call.cost : 0.5,
    NonBilledCost: null,
    SpanType: call?.type ?? "",
    ErrorType: "",
    RagContextCount: 0,
    InputHash: "0",
    DeploymentEnvironment: "",
    ProjectedAt: at(seed.start),
  };
}

/** Each trace's `trace_analytics` row, at its root, carrying the source it counts under. */
function traceAnalyticsRow(root: SpanSeed): Record<string, unknown> {
  const origin = ORIGINS.get(`${root.tenant}/${root.trace}`) ?? "application";
  return {
    TenantId: root.tenant,
    TraceId: root.trace,
    Version: "1",
    OccurredAt: at(root.start),
    CreatedAt: at(root.start),
    UpdatedAt: at(root.start),
    TraceName: root.trace,
    Origin: origin,
    Attributes: { "langwatch.origin": origin },
  };
}

describe("given loops, retries and edge cases of both sources, and the gathered up-loops", () => {
  let harness: LangWatchQLClickHouseHarness;
  let client: ClickHouseClient;

  /**
   * The query's rows, or its error, floored as the service sends it, and the SQL sent. Steps keep
   * the query's order, which the ranking defines; daily's rows are sorted, as its order is not.
   */
  async function run({
    sql,
    list,
    week,
    ordered,
  }: {
    sql: string;
    list: readonly string[];
    week: Record<string, unknown>;
    ordered: boolean;
  }): Promise<{ sent: string; rows?: string; error?: string }> {
    const sent = floorLangWatchQLDedup({
      sql,
      database: harness.names.database,
      views: LOOPS_VIEWS,
    });
    try {
      const result = await client.query({
        query: sent,
        query_params: { ...week, dashboard_context_sources: list },
        format: "JSONEachRow",
      });
      const rows = (await result.json<Record<string, unknown>>()).map((row) => JSON.stringify(row));
      return { sent, rows: JSON.stringify(ordered ? rows : rows.toSorted()) };
    } catch (error) {
      return { sent, error: error instanceof Error ? error.message.slice(0, 600) : String(error) };
    }
  }

  /** The gathered steps with a tie at rank 3 broken by name, as the catalogue's form breaks it. */
  function mainTieBroken(): string {
    const sql = sqlOf({ label: STEPS, form: "main" });
    expect(sql.split(MAIN_ORDER)).toHaveLength(2);
    return sql.replace(MAIN_ORDER, TIE_BROKEN_ORDER);
  }

  /** The gathered form of `label`, steps with its rank-3 tie broken so the order is comparable. */
  const mainOf = (label: Label) =>
    label === STEPS ? mainTieBroken() : sqlOf({ label, form: "main" });

  /** Each label's rows in both forms, compared; returns the catalogue's, parsed. */
  async function expectMainRows({
    list,
    week,
  }: {
    list: readonly string[];
    week: Record<string, unknown>;
  }): Promise<Map<string, Record<string, unknown>[]>> {
    const rows = new Map<string, Record<string, unknown>[]>();
    const compare = async (label: Label): Promise<void> => {
      const ordered = label === STEPS;
      const [now, before] = await Promise.all([
        run({ sql: sqlOf({ label, form: "catalogue" }), list, week, ordered }),
        run({ sql: mainOf(label), list, week, ordered }),
      ]);
      expect(now.sent, `${label} now`).toContain("spans__floor(");
      expect(before.sent, `${label} before`).toContain("spans__floor(");
      expect(now.error, `${label} now`).toBeUndefined();
      expect(before.error, `${label} before`).toBeUndefined();
      expect(now.rows, `${label} under ${list.join()}`).toBe(before.rows);
      const parsed = (JSON.parse(now.rows ?? "[]") as string[]).map(
        (row) => JSON.parse(row) as Record<string, unknown>,
      );
      rows.set(label, parsed);
    };
    await Promise.all(LABELS.map(compare));
    return rows;
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "stock-widgets-memory-headroom-rows",
      facts: "migrated",
    });
    const { names, factDatabase: facts } = harness;
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names,
        sourceDatabase: facts,
        views: LOOPS_VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views: LOOPS_VIEWS, sourceDatabase: facts });

    const roots = SPANS.filter((seed) => seed.parent === null);
    const inserts: [string, Record<string, unknown>[]][] = [
      ["trace_analytics", roots.filter(hasTraceRow).map(traceAnalyticsRow)],
      ["stored_spans", SPANS.map(storedSpanRow)],
      ["span_analytics", SPANS.map(spanAnalyticsRow)],
    ];
    for (const [table, values] of inserts) {
      await harness.admin.insert({ table: `${facts}.${table}`, format: "JSONEachRow", values });
    }

    client = createClient({
      ...harness.restrictedConnection(),
      database: names.database,
      clickhouse_settings: { [names.tenantSetting]: harness.tenantA.keyHash },
    });
    await expectRestrictedIdentity({ client, names });
  }, 600_000);

  afterAll(async () => {
    await client?.close();
    await harness?.stop();
  });

  /** @scenario "up-loops returns the gathered form's rows (before ADR-009)" */
  it.each(LISTS)(
    "returns the gathered form's daily and steps rows for the seeded week under $list",
    async ({ list }) => {
      const rows = await expectMainRows({ list, week: SEEDED_WEEK });
      // Application's top three are 6, 5 and 3 traces; Langy's only three steps repeat once each.
      // Tenant B's intruder loops in 8 traces would rank first if either form let them in.
      const steps = stepNames(rows.get(STEPS));
      expect(steps).toEqual(["chat", "lookup", "search"]);
      expect(rows.get("up-loops/daily")?.length, "daily rows").toBeGreaterThan(0);
    },
  );

  /** The catalogue form's rows of `label` over the seeded week, parsed; fails on an error. */
  async function catalogueRows({
    label,
    list,
  }: {
    label: Label | typeof REPEATED | typeof TOTALS;
    list: readonly string[];
  }): Promise<Record<string, unknown>[]> {
    const sql = sqlOf({ label, form: "catalogue" });
    const result = await run({ sql, list, week: SEEDED_WEEK, ordered: false });
    // Totals reads no spans, so this asks that no read of them is left off the floored twin.
    expect(result.sent, label).not.toMatch(/FROM spans\b/);
    expect(result.error, `${label} under ${list.join()}`).toBeUndefined();
    return (JSON.parse(result.rows ?? "[]") as string[]).map(
      (row) => JSON.parse(row) as Record<string, unknown>,
    );
  }

  /** @scenario "up-loops counts a trace that both loops and retries once in the share" */
  it.each(REPEATED_IN_WEEK)(
    "counts each repeated trace once under $list, where daily's kinds sum to $summed",
    async ({ list, traces, summed }) => {
      const [[repeated], daily, [totals]] = await Promise.all([
        catalogueRows({ label: REPEATED, list }),
        catalogueRows({ label: "up-loops/daily", list }),
        catalogueRows({ label: TOTALS, list }),
      ]);
      const dailySum = daily.reduce(
        (sum, row) => sum + Number(row.looped_traces) + Number(row.retried_traces),
        0,
      );
      expect(Number(repeated?.traces), "distinct repeated traces").toBe(traces);
      expect(dailySum, "daily's looped and retried, summed").toBe(summed);
      expect(Number(repeated?.traces), "within the period's traffic").toBeLessThanOrEqual(
        Number(totals?.traces),
      );
    },
  );

  /** @scenario "up-loops returns the gathered form's rows (before ADR-009)" */
  it.each(LISTS)(
    "returns the gathered form's rows, a tie at rank 3 broken by name, under $list",
    async ({ list }) => {
      const rows = await expectMainRows({ list, week: TIE_WEEK });
      const steps = stepNames(rows.get(STEPS));
      expect(steps).toEqual(list.includes("application") ? ["alpha", "beta", "delta"] : []);
    },
  );

  /** @scenario "up-loops returns the gathered form's rows (before ADR-009)" */
  it.each(LISTS)(
    "returns no rows from either form over an empty week under $list",
    async ({ list }) => {
      const rows = await expectMainRows({ list, week: EMPTY_WEEK });
      for (const label of LABELS) expect(rows.get(label), label).toEqual([]);
    },
  );

  /** @scenario "up-loops returns the gathered form's rows (before ADR-009)" */
  it.each(LISTS)(
    "counts no retry for a failed call whose later call has another parent under $list",
    async ({ list }) => {
      const rows = await expectMainRows({ list, week: OTHER_PARENT_WEEK });
      for (const label of LABELS) expect(rows.get(label), label).toEqual([]);
    },
  );
});
