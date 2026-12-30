/**
 * The views the spend comparison and rollout checks tests read, and the spend memory test's
 * tenant and seed: a month of traces in each period, one conversation each.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import type { LangWatchQLResourceLimits } from "@langwatch/analytics-contract/langwatch-ql-limits";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { type LangWatchQLClickHouseHarness, selectRows } from "./lwql-clickhouse-harness.ts";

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
export const SPEND_PARAMETERS = {
  dashboard_context_period_start: new Date(PERIOD_START).toISOString(),
  dashboard_context_period_end: new Date(PERIOD_END).toISOString(),
  dashboard_context_granularity_seconds: 86_400,
  dashboard_context_timezone: "UTC",
  dashboard_context_sources: ["application"],
};

/**
 * Traces in each period, 2.5M conversations each, just past a hash set's doubling at 2^21. A
 * period's i-th trace shares conversation i with the other's, but every tenth, which has none and
 * counts as its own. Every fourth trace is unpriced; the rest cost 0.25.
 */
const PERIOD_TRACES = 2_500_000;

/** Every fourth trace is unpriced. */
const PRICED_SHARE = 3 / 4;
/** The row the shipped form returns over the seed, exactly. */
export const SPEND_EXPECTED = {
  conversations: PERIOD_TRACES,
  conversations_prev: PERIOD_TRACES,
  cost: 0.25 * PERIOD_TRACES * PRICED_SHARE,
  cost_prev: 0.25 * PERIOD_TRACES * PRICED_SHARE,
} as const;

const SPEND_TENANT_ID = "spend-memory-headroom";
export const SPEND_TENANT = {
  name: "SPEND",
  tenantId: SPEND_TENANT_ID,
  keyHash: capabilities.tenantCapability({ secret: `raw-lwql-key-${SPEND_TENANT_ID}-DO-NOT-LOG` }),
};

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

const TRACE_COLUMNS =
  "TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, Origin, Attributes";
const APPLICATION = "'agent', 'application', map('langwatch.origin', 'application')";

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

/** Seeds the tenant once the views are provisioned, checks its row count, returns seconds. */
export async function seedSpendTenant({
  harness,
}: {
  harness: LangWatchQLClickHouseHarness;
}): Promise<number> {
  const facts = harness.factDatabase;
  // One INSERT ... SELECT can outlast the driver's default 30 s on a slow runner.
  const seeder = harness.openAdminClient({ requestTimeoutMs: SEED_BUDGET_SECONDS * 1000 });
  const seedStartedAt = performance.now();
  try {
    await seeder.command({
      query: `INSERT INTO ${facts}.trace_analytics (${TRACE_COLUMNS}, ConversationId, TotalCost)
    SELECT {tenantId:String}, tid, '1', occ, occ, occ, ${APPLICATION}, conversation, cost
    FROM ${SPEND_TRACES}`,
      query_params: {
        tenantId: SPEND_TENANT.tenantId,
        start: literal(PERIOD_START),
        previousStart: literal(PREVIOUS_START),
      },
      clickhouse_settings: SEED_SETTINGS,
    });
  } finally {
    // A failed close must not replace a failed insert's error.
    await seeder.close().catch(() => undefined);
  }
  const seedSeconds = (performance.now() - seedStartedAt) / 1000;

  const rows = 2 * PERIOD_TRACES;
  const [seeded] = await selectRows<{ n: string }>(
    harness.admin,
    `SELECT count() AS n FROM ${facts}.trace_analytics WHERE TenantId = '${SPEND_TENANT.tenantId}'`,
  );
  if (Number(seeded?.n) !== rows) {
    throw new Error(`seed wrote ${seeded?.n} trace_analytics rows, not ${rows}`);
  }
  return seedSeconds;
}
