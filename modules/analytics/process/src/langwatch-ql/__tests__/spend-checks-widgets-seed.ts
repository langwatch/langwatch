/**
 * The views, tenants and seed the spend comparison and rollout checks memory test reads: a month
 * of traces in each period, one conversation each, and a release with months of evaluations.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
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

const SEED_BUDGET_SECONDS = 300;

/** The views both queries read; prompt_versions, a Postgres view, gets an empty stand-in. */
const READ_VIEWS = new Set(["trace_metrics", "evaluation_metrics"]);
export const SPEND_CHECKS_VIEWS = LWQL_VIEW_CATALOG.filter((view) => READ_VIEWS.has(view.name));
const PROMPT_VERSIONS = "prompt_versions";

const DAY_MS = 86_400_000;
const PERIOD_DAYS = 30;
const PERIOD_END = Math.floor(Date.now() / DAY_MS) * DAY_MS;
const PERIOD_START = PERIOD_END - PERIOD_DAYS * DAY_MS;
const PREVIOUS_START = PERIOD_START - PERIOD_DAYS * DAY_MS;
/** Traces start a minute or more inside their period. */
const SPREAD_MS = PERIOD_DAYS * DAY_MS - 120_000;

/** As a board sends them: instants, which the executor binds as Unix seconds. */
export const SPEND_CHECKS_PARAMETERS = {
  dashboard_context_period_start: new Date(PERIOD_START).toISOString(),
  dashboard_context_period_end: new Date(PERIOD_END).toISOString(),
  dashboard_context_granularity_seconds: 86_400,
  dashboard_context_timezone: "UTC",
  dashboard_context_sources: ["application"],
};

/**
 * Traces in each period: 2.5M distinct conversations a period hold main's two exact distinct
 * states past the cap; each period's i-th trace shares conversation i, but every tenth trace,
 * which has none and counts as its own. Every fourth trace is unpriced; the rest cost 0.25.
 */
const PERIOD_TRACES = 2_500_000;
/**
 * The release: 100,000 traces in each week around it, one check each (three in four passed),
 * every tenth with a second, unscored verdict; and 3M older verdicts main's dedup reads whole.
 */
const WINDOW_TRACES = 100_000;
const HISTORY_EVALUATIONS = 3_000_000;
/** An hour into the last week, so the after window ends at the period's end. */
const CHANGE = PERIOD_END - 7 * DAY_MS + 3_600_000;
/** Six days, so each week's traces end before the window does. */
const WINDOW_SPREAD_MS = 6 * DAY_MS;
/** Before the spend query's floor (PREVIOUS_START), so no read of it ever reaches them. */
const HISTORY_START = PERIOD_END - 150 * DAY_MS;
const HISTORY_SPREAD_MS = 85 * DAY_MS;

/** Every fourth spend trace is unpriced, and every fourth check failed. */
const PRICED_SHARE = 3 / 4;
const PASSED_SHARE = 3 / 4;
/** The rows each query's shipped form returns over the seed, exactly. */
export const SPEND_CHECKS_EXPECTED = {
  spend: {
    conversations: PERIOD_TRACES,
    conversations_prev: PERIOD_TRACES,
    cost: 0.25 * PERIOD_TRACES * PRICED_SHARE,
    cost_prev: 0.25 * PERIOD_TRACES * PRICED_SHARE,
  },
  checks: {
    before_checks: WINDOW_TRACES,
    after_checks: WINDOW_TRACES,
    before_rate: PASSED_SHARE,
    after_rate: PASSED_SHARE,
  },
} as const;

const tenant = (tenantId: string, name: string) => ({
  name,
  tenantId,
  keyHash: capabilities.tenantCapability({ secret: `raw-lwql-key-${tenantId}-DO-NOT-LOG` }),
});
/** Apart, so each query's run reads only its own seed. */
export const SPEND_TENANT = tenant("spend-memory-headroom", "SPEND");
export const CHECKS_TENANT = tenant("checks-memory-headroom", "CHECKS");

/** As the attribution seed writes them: whole blocks, so stopped merges pile up few parts. */
const SEED_SETTINGS = {
  max_insert_threads: "1",
  min_insert_block_size_rows: "262144",
  min_insert_block_size_bytes: "0",
} as const;

/** A DateTime64(3) literal the seed's parameters take. */
const literal = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

const traceId = "lower(hex(MD5(concat({tenantId:String}, '-', toString(t)))))";

/** Trace t: the i-th of its period, the page period for the first half, the one before after. */
const SPEND_TRACES = `(
    SELECT number AS t, t % ${PERIOD_TRACES} AS i, ${traceId} AS tid,
      if(t >= ${PERIOD_TRACES}, {previousStart:DateTime64(3)}, {start:DateTime64(3)})
        + toIntervalMillisecond(60000 + intDiv(i * ${SPREAD_MS}, ${PERIOD_TRACES})) AS occ,
      if(i % 10 = 0, '', concat('conversation-', toString(i))) AS conversation,
      if(i % 4 = 0, NULL, 0.25) AS cost
    FROM numbers(${2 * PERIOD_TRACES})
  )`;

/** Trace t: the k-th of the week before the change on v1, or of the week after on v2. */
const CHECKS_TRACES = `(
    SELECT number AS t, t % ${WINDOW_TRACES} AS k, t >= ${WINDOW_TRACES} AS after,
      ${traceId} AS tid,
      {change:DateTime64(3)} + toIntervalMillisecond(
        toInt64(intDiv(k * ${WINDOW_SPREAD_MS}, ${WINDOW_TRACES})) - if(after, 0, ${7 * DAY_MS})
      ) AS occ,
      if(k % 7 = 0, NULL, concat('topic-', toString(k % 20))) AS topic,
      if(after, 'v2', 'v1') AS version
    FROM numbers(${2 * WINDOW_TRACES})
  )`;

/** Verdict n of the release's history, months before the period, on traces never stored. */
const HISTORY = `(
    SELECT number AS n, lower(hex(MD5(concat({tenantId:String}, '-history-', toString(n))))) AS id,
      {historyStart:DateTime64(3)}
        + toIntervalMillisecond(intDiv(n * ${HISTORY_SPREAD_MS}, ${HISTORY_EVALUATIONS})) AS at
    FROM numbers(${HISTORY_EVALUATIONS})
  )`;

const TRACE_COLUMNS =
  "TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, Origin, Attributes";
const EVALUATION_COLUMNS =
  "TenantId, EvaluationId, Version, OccurredAt, CreatedAt, UpdatedAt, EvaluatorType, " +
  "EvaluatorName, Status, IsGuardrail, Passed, TraceId, Origin";
const APPLICATION = "'agent', 'application', map('langwatch.origin', 'application')";
const VERDICT = "'llm', 'Helpfulness', 'processed', false";

type SeedStatement = { query: string; params: Record<string, string> };

/** Statements writing both tenants' traces and the release's verdicts, recent and historic. */
function seedStatements({ facts }: { facts: string }): SeedStatement[] {
  const spend = { tenantId: SPEND_TENANT.tenantId };
  const checks = { tenantId: CHECKS_TENANT.tenantId, change: literal(CHANGE) };
  return [
    {
      query: `INSERT INTO ${facts}.trace_analytics (${TRACE_COLUMNS}, ConversationId, TotalCost)
    SELECT {tenantId:String}, tid, '1', occ, occ, occ, ${APPLICATION}, conversation, cost
    FROM ${SPEND_TRACES}`,
      params: { ...spend, start: literal(PERIOD_START), previousStart: literal(PREVIOUS_START) },
    },
    {
      query: `INSERT INTO ${facts}.trace_analytics
      (${TRACE_COLUMNS}, TopicId, AppVersion, TotalCost)
    SELECT {tenantId:String}, tid, '1', occ, occ, occ, ${APPLICATION}, topic, version, 0.5
    FROM ${CHECKS_TRACES}`,
      params: checks,
    },
    {
      query: `INSERT INTO ${facts}.evaluation_analytics (${EVALUATION_COLUMNS})
    SELECT {tenantId:String}, concat(tid, '-', toString(n)), '1', occ + toIntervalMinute(2),
      occ, occ, ${VERDICT}, if(n = 1, NULL, toBool(k % 4 != 0)), tid, 'application'
    FROM ${CHECKS_TRACES}
    ARRAY JOIN [0, 1] AS n
    WHERE n = 0 OR k % 10 = 0`,
      params: checks,
    },
    {
      query: `INSERT INTO ${facts}.evaluation_analytics (${EVALUATION_COLUMNS})
    SELECT {tenantId:String}, id, '1', at, at, at, ${VERDICT}, true,
      concat('gone-', toString(n)), 'application'
    FROM ${HISTORY}`,
      params: { tenantId: CHECKS_TENANT.tenantId, historyStart: literal(HISTORY_START) },
    },
  ];
}

/**
 * Provisions the views and the access model with `limits`, an empty prompt_versions table the
 * release lookup reads, and maps each of `tenants`' keys.
 */
export async function provisionSpendChecksViews({
  harness,
  limits,
  tenants = [],
}: {
  harness: LangWatchQLClickHouseHarness;
  limits?: LangWatchQLResourceLimits;
  tenants?: readonly { keyHash: string; tenantId: string }[];
}): Promise<void> {
  const { names, factDatabase: facts } = harness;
  await harness.applyAsAdmin(
    viewProvisioning.setupStatements({
      names,
      sourceDatabase: facts,
      views: SPEND_CHECKS_VIEWS,
      dedup: SHIPPED_LWQL_DEDUP,
    }),
  );
  await harness.applyAccessModel({
    views: SPEND_CHECKS_VIEWS,
    sourceDatabase: facts,
    ...(limits ? { limits } : {}),
  });
  const promptVersions = LWQL_VIEW_CATALOG.find((view) => view.name === PROMPT_VERSIONS);
  if (!promptVersions) throw new Error(`the catalogue lacks "${PROMPT_VERSIONS}"`);
  const columns = promptVersions.columns.map((column) => `\`${column.name}\` ${column.type}`);
  const table = `${names.database}.${PROMPT_VERSIONS}`;
  await harness.applyAsAdmin([
    `CREATE TABLE IF NOT EXISTS ${table} (${columns.join(", ")}) ENGINE = Memory`,
    `GRANT SELECT ON ${table} TO ${names.restrictedUser}`,
  ]);
  if (tenants.length === 0) return;
  await harness.admin.insert({
    table: `${facts}.${names.keyMapTable}`,
    format: "JSONEachRow",
    values: tenants.map(({ keyHash, tenantId }) => ({ KeyHash: keyHash, TenantId: tenantId })),
  });
}

/** Seeds both tenants once the views are provisioned, checks the row counts, returns seconds. */
export async function seedSpendChecksTenants({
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
    request_timeout: SEED_BUDGET_SECONDS * 1000,
  });
  const seedStartedAt = performance.now();
  try {
    for (const { query, params } of seedStatements({ facts })) {
      await seeder.command({ query, query_params: params, clickhouse_settings: SEED_SETTINGS });
    }
  } finally {
    // A failed close must not replace a failed insert's error.
    await seeder.close().catch(() => undefined);
  }
  const seedSeconds = (performance.now() - seedStartedAt) / 1000;

  const expected = [
    { table: "trace_analytics", tenantId: SPEND_TENANT.tenantId, rows: 2 * PERIOD_TRACES },
    { table: "trace_analytics", tenantId: CHECKS_TENANT.tenantId, rows: 2 * WINDOW_TRACES },
    {
      table: "evaluation_analytics",
      tenantId: CHECKS_TENANT.tenantId,
      rows: 2 * WINDOW_TRACES + (2 * WINDOW_TRACES) / 10 + HISTORY_EVALUATIONS,
    },
  ];
  for (const { table, tenantId, rows } of expected) {
    const [seeded] = await selectRows<{ n: string }>(
      harness.admin,
      `SELECT count() AS n FROM ${facts}.${table} WHERE TenantId = '${tenantId}'`,
    );
    if (Number(seeded?.n) !== rows) {
      throw new Error(`seed wrote ${seeded?.n} ${table} rows for ${tenantId}, not ${rows}`);
    }
  }
  return seedSeconds;
}
