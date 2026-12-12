import { createClient } from "@clickhouse/client";
import type { LangWatchQLResourceLimits } from "@langwatch/analytics-contract/langwatch-ql-limits";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  type LangWatchQLClickHouseHarness,
  selectRows,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const capabilities = LangWatchQLCapabilityService.create();

const LOOPS_SEED_BUDGET_SECONDS = 300;

/** The views up-loops reads: the spans, the span facts, and the traces' sources. */
const READ_VIEWS = new Set(["spans", "span_metrics", "trace_metrics"]);
export const LOOPS_VIEWS = LWQL_VIEW_CATALOG.filter((view) => READ_VIEWS.has(view.name));

const DAY_MS = 86_400_000;
const PERIOD_DAYS = 30;
const PERIOD_END = Math.floor(Date.now() / DAY_MS) * DAY_MS;
const PERIOD_START = PERIOD_END - PERIOD_DAYS * DAY_MS;
/** Traces start a minute or more inside the period, so every call of one falls in it. */
const SPREAD_MS = PERIOD_DAYS * DAY_MS - 120_000;

/** As a board sends them: instants, which the executor binds as Unix seconds. */
export const LOOPS_PARAMETERS = {
  dashboard_context_period_start: new Date(PERIOD_START).toISOString(),
  dashboard_context_period_end: new Date(PERIOD_END).toISOString(),
  dashboard_context_granularity_seconds: 86_400,
  dashboard_context_timezone: "UTC",
  dashboard_context_sources: ["application"],
};

/**
 * Few traces keep each span read's source set small (30k keys); 20 retries a trace give main 1.4M
 * repeat rows to gather whole, which the catalogue streams, over 4.6M spans a table.
 */
const TRACES = 100_000;
/** Tenths of the traces from another source, which every span read's source set holds. */
const OTHER_SOURCE_TENTHS = 3;
/** Model calls retried under their own parent: each is one repeat row, read by no gather. */
const RETRY_GROUPS = 20;
/** One tool's calls: the first three share an input and loop, the others each have their own. */
const TOOL_CALLS = 5;
const LOOPED_CALLS = 3;
const MODEL_STEPS = 5;
const TOOL_STEPS = 7;
const FIRST_TOOL_CALL = 1 + 2 * RETRY_GROUPS;
/** Spans a trace has: its root, two calls a retry group and its tool calls. */
const LOOPS_SPANS_PER_TRACE = FIRST_TOOL_CALL + TOOL_CALLS;

/**
 * The catalogue's up-loops rows here: one a day, as every day holds traces; the top 3 steps; and
 * repeated's one count.
 */
export const LOOPS_EXPECTED_ROWS = {
  "up-loops/daily": PERIOD_DAYS,
  "up-loops/steps": Math.min(3, MODEL_STEPS + TOOL_STEPS),
  "up-loops/repeated": 1,
} as const;

const tenantId = "loops-memory-headroom";
export const LOOPS_TENANT = {
  name: "LOOPS",
  tenantId,
  keyHash: capabilities.tenantCapability({ secret: `raw-lwql-key-${tenantId}-DO-NOT-LOG` }),
};

/** As the attribution seed writes them: whole blocks, so stopped merges pile up few parts. */
const SEED_SETTINGS = {
  max_insert_threads: "1",
  min_insert_block_size_rows: "262144",
  min_insert_block_size_bytes: "0",
} as const;

/** Trace t: spread evenly over the period, from another source for the first tenths of ten. */
const SEED_TRACES = `(
    SELECT number AS t,
      lower(hex(MD5(concat({tenantId:String}, '-', toString(t))))) AS tid,
      if(t % 10 < ${OTHER_SOURCE_TENTHS}, 'simulation', 'application') AS origin,
      toDateTime64({end:DateTime64(3)}, 3)
        - toIntervalMillisecond(intDiv(t * ${SPREAD_MS}, ${TRACES}) + 60000) AS occ
    FROM numbers(${TRACES})
  )`;

/**
 * Each trace's spans, a millisecond apart: a root; per retry group, under its own parent, a failed
 * model call (unpriced in every fourth trace) and its retry; then one tool's calls below the root.
 */
const SEED_SPANS = `(
    SELECT tid, n, occ + toIntervalMillisecond(n) AS start,
      n >= ${FIRST_TOOL_CALL} AS tool,
      if(n = 0, 'r', concat('s', toString(n))) AS span,
      multiIf(n = 0, NULL, tool, 'r', concat('p', toString(intDiv(n - 1, 2)))) AS parent,
      multiIf(n = 0, 'agent', tool, concat('search-', toString(t % ${TOOL_STEPS})),
        concat('chat-', toString(t % ${MODEL_STEPS}))) AS name,
      multiIf(n = 0, '', tool, 'tool', 'llm') AS type,
      if(NOT tool AND n % 2 = 1, 2, 1) AS status,
      multiIf(n = 0, 0.25, tool AND n = ${FIRST_TOOL_CALL + LOOPED_CALLS - 1}, NULL, tool, 0.125,
        n % 2 = 1 AND t % 4 = 0, NULL, 0.5) AS cost,
      multiIf(NOT tool, '', n < ${FIRST_TOOL_CALL + LOOPED_CALLS}, 'repeated',
        concat('distinct-', toString(n))) AS input
    FROM ${SEED_TRACES}
    ARRAY JOIN range(${LOOPS_SPANS_PER_TRACE}) AS n
  )`;

/** Statements writing the tenant's traces, its spans as stored and its span facts. */
function seedStatements({ facts }: { facts: string }): string[] {
  return [
    `INSERT INTO ${facts}.trace_analytics (TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, Origin, Attributes)
    SELECT {tenantId:String}, tid, '1', occ, occ, occ, 'agent', origin, map('langwatch.origin', origin)
    FROM ${SEED_TRACES}`,
    `INSERT INTO ${facts}.stored_spans (ProjectionId, TenantId, TraceId, SpanId, ParentSpanId, StartTime, EndTime, DurationMs, SpanName, SpanAttributes, StatusCode, Cost, CreatedAt, UpdatedAt)
    SELECT concat({tenantId:String}, '/', tid, '/', span), {tenantId:String}, tid, span, parent,
      start, start + toIntervalMillisecond(100), 100, name,
      map('langwatch.span.type', type, 'langwatch.input', input), status, cost, start, start
    FROM ${SEED_SPANS}`,
    `INSERT INTO ${facts}.span_analytics (TenantId, TraceId, SpanId, ParentSpanId, StartTime, EndTime, DurationMs, SpanName, StatusCode, Cost, SpanType, ProjectedAt)
    SELECT {tenantId:String}, tid, span, parent, start, start + toIntervalMillisecond(100), 100,
      name, status, cost, type, start
    FROM ${SEED_SPANS}`,
  ];
}

/** Provisions the views and the access model with `limits`, and maps the tenant's key. */
export async function provisionLoopsViews({
  harness,
  limits,
}: {
  harness: LangWatchQLClickHouseHarness;
  limits: LangWatchQLResourceLimits;
}): Promise<void> {
  const { names, factDatabase: facts } = harness;
  await harness.applyAsAdmin(
    viewProvisioning.setupStatements({
      names,
      sourceDatabase: facts,
      views: LOOPS_VIEWS,
      dedup: SHIPPED_LWQL_DEDUP,
    }),
  );
  await harness.applyAccessModel({ views: LOOPS_VIEWS, sourceDatabase: facts, limits });
  await harness.admin.insert({
    table: `${facts}.${names.keyMapTable}`,
    format: "JSONEachRow",
    values: [{ KeyHash: LOOPS_TENANT.keyHash, TenantId: LOOPS_TENANT.tenantId }],
  });
}

/** Seeds the tenant once the views are provisioned, checks its span count, returns the seconds. */
export async function seedLoopsTenant({
  harness,
}: {
  harness: LangWatchQLClickHouseHarness;
}): Promise<number> {
  const facts = harness.factDatabase;
  // One INSERT ... SELECT can outlast the driver's default 30 s on a slow runner.
  const seeder = createClient({
    url: harness.container.getHttpUrl(),
    username: ADMIN_USER,
    password: ADMIN_PASSWORD,
    request_timeout: LOOPS_SEED_BUDGET_SECONDS * 1000,
  });
  const seedStartedAt = performance.now();
  try {
    for (const query of seedStatements({ facts })) {
      await seeder.command({
        query,
        query_params: {
          tenantId: LOOPS_TENANT.tenantId,
          end: new Date(PERIOD_END).toISOString().slice(0, 23).replace("T", " "),
        },
        clickhouse_settings: SEED_SETTINGS,
      });
    }
  } finally {
    // A failed close must not replace a failed insert's error.
    await seeder.close().catch(() => undefined);
  }
  const seedSeconds = (performance.now() - seedStartedAt) / 1000;

  const expected = TRACES * LOOPS_SPANS_PER_TRACE;
  for (const table of ["stored_spans", "span_analytics"]) {
    const [seeded] = await selectRows<{ n: string }>(
      harness.admin,
      `SELECT count() AS n FROM ${facts}.${table} WHERE TenantId = '${LOOPS_TENANT.tenantId}'`,
    );
    if (Number(seeded?.n) !== expected) {
      throw new Error(`seed wrote ${seeded?.n} ${table} rows, not ${expected}`);
    }
  }
  return seedSeconds;
}
