/**
 * One project with six months of traces and coding-agent events, every row written twice and
 * carrying KB payloads: the long history a small read pays for (langwatch/langwatch#10227).
 */
import { createHash } from "node:crypto";

import { createClient } from "@clickhouse/client";
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";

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
import { provisionFinalTwins } from "./lwql-final-twins.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();

/** The views the suite reads; none maps Postgres. */
export const VIEWS = LWQL_VIEW_CATALOG.filter((view) =>
  ["traces", "trace_metrics", "coding_session_events"].includes(view.name),
);
const TRACES_VIEW = VIEWS.filter((view) => view.name === "traces");

/** The views with traces' floor column dropped, so the floor rewrite sends traces as written. */
export const VIEWS_WITH_TRACES_AS_WRITTEN = VIEWS.map((view) => {
  const { floorColumn, ...dedup } = view.dedup;
  return view.name !== "traces" || floorColumn === undefined ? view : { ...view, dedup };
});

const TENANT_ID = "latest-in-order-memory";

/** A seeded tenant and the key-map hash its reads carry. */
export type LongHistoryTenant = { tenantId: string; keyHash: string };

/** A tenant of this seed, its key hash derived as production derives it. */
export function longHistoryTenant(tenantId: string): LongHistoryTenant {
  return {
    tenantId,
    keyHash: LangWatchQLCapabilityService.create().tenantCapability({
      secret: `raw-lwql-key-${tenantId}-DO-NOT-LOG`,
    }),
  };
}

export const TENANT = longHistoryTenant(TENANT_ID);

/** Rows inside the day the reads ask for: under their LIMIT 100, so each read scans to the end. */
export const RECENT_ROWS = 50;
/** Rows over the 182 days that end two days ago: about 26 weekly partitions. */
export const HISTORY_ROWS = 30_000;
/** Bytes of each trace's input, output and attributes blob. */
export const PAYLOAD_BYTES = 2_048;
/** How long one seed insert may take before the driver gives up on a slow runner. */
const SEED_TIMEOUT_SECONDS = 120;

const DAY_MS = 86_400_000;
/** Days the history spans, ending two days ago: about 26 weekly partitions. */
export const HISTORY_DAYS = 182;
/** Agents a recent row's latest version names; its superseded version names `stale`. */
const AGENTS = 7;
const KEEP = 0;

/** Wide rows: one block per insert and one insert thread keep the seed's own memory small. */
const SEED_SETTINGS = {
  max_threads: 1,
  max_insert_threads: "1",
  max_block_size: "65536",
  min_insert_block_size_rows: "65536",
  min_insert_block_size_bytes: "0",
} as const;

/** Every row's two writes, each its own insert, so the superseded one stays in its own part. */
const VERSIONS = [
  { version: 1, latest: false },
  { version: 2, latest: true },
] as const;
type Write = (typeof VERSIONS)[number];

export const traceIdOf = (t: number, tenantId = TENANT_ID) =>
  createHash("md5").update(`${tenantId}-${t}`).digest("hex");
export const recordIdOf = (t: number, tenantId = TENANT_ID) =>
  createHash("sha256").update(`${tenantId}-event-${t}`).digest("hex");
/** What a row's latest version carries, so a read can tell it from the superseded one. */
export const latestDurationOf = (t: number) => 1_000 + t;
export const latestAgentOf = (t: number) => `agent-${t % AGENTS}`;
export const latestCostOf = (t: number) => (t + 1) / 100;

/** Row t: the first RECENT_ROWS ten minutes apart before now, the rest spread over the history. */
const rowsOf = ({ historyRows, historyDays }: { historyRows: number; historyDays: number }) => `(
  SELECT number AS t,
    if(t < ${RECENT_ROWS},
      toDateTime64({now:DateTime64(3)}, 3) - toIntervalMinute(10 * (t + 1)),
      toDateTime64({historyEnd:DateTime64(3)}, 3)
        - toIntervalMillisecond(intDiv(greatest(toInt64(t) - ${RECENT_ROWS}, 0) * ${historyDays * DAY_MS}, ${historyRows}))) AS occ
  FROM numbers(${RECENT_ROWS + historyRows})
)`;

/** What one insert writes: which version, into which database, over how much history. */
type Insert = { facts: string; write: Write; historyRows: number; historyDays: number };

const traceId = `lower(hex(MD5(concat({tenantId:String}, '-', toString(t)))))`;
const updatedAt = ({ version }: Write) => `occ + toIntervalMinute(${version})`;
const duration = ({ latest }: Write) => (latest ? `1000 + t` : `1`);
const agent = ({ latest }: Write) =>
  latest ? `concat('agent-', toString(t % ${AGENTS}))` : `'stale'`;
const payload = (tag: string) => `concat(${traceId}, ':', repeat('${tag}', ${PAYLOAD_BYTES}))`;
const attributes = (write: Write) =>
  `map('langwatch.origin', 'application', 'laze.agent.name', ${agent(write)}, 'app.context', ${payload("a")})`;

function traceSummariesInsert({ facts, write, ...history }: Insert): string {
  return `
    INSERT INTO ${facts}.trace_summaries (ProjectionId, TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, TotalDurationMs, Attributes, ComputedInput, ComputedOutput, _retention_days)
    SELECT ${traceId}, {tenantId:String}, ${traceId}, '${write.version}', occ, occ, ${updatedAt(write)},
      concat('agent-', toString(t % 40)), ${duration(write)}, ${attributes(write)},
      ${payload("i")}, ${payload("o")}, ${KEEP}
    FROM ${rowsOf(history)}
  `;
}

function traceAnalyticsInsert({ facts, write, ...history }: Insert): string {
  return `
    INSERT INTO ${facts}.trace_analytics (TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, Origin, TotalDurationMs, HasError, Attributes, _retention_days)
    SELECT {tenantId:String}, ${traceId}, '${write.version}', occ, occ, ${updatedAt(write)},
      concat('agent-', toString(t % 40)), 'application', ${duration(write)}, false,
      ${attributes(write)}, ${KEEP}
    FROM ${rowsOf(history)}
  `;
}

/**
 * Recent rows are model calls in five sessions that declare nothing, so each keeps its stored
 * Attributes. Older sessions hold 50 events, a prompt and a declaration carrying the blob in ten.
 */
function codingEventsInsert({ facts, write, ...history }: Insert): string {
  const olderKind = `multiIf(t % 10 = 0, 'user_prompt', t % 10 = 1, 'prompt_attributes_declared', 'model_call')`;
  const kind = `if(t < ${RECENT_ROWS}, 'model_call', ${olderKind})`;
  return `
    INSERT INTO ${facts}.coding_agent_session_events (TenantId, SessionId, TimeUnixMs, RecordId, EventKind, Agent, Model, CostUsd, UpdatedAt, Attributes, _retention_days)
    SELECT {tenantId:String},
      if(t < ${RECENT_ROWS}, concat('recent-session-', toString(t % 5)), concat('session-', toString(intDiv(t, 50)))),
      occ, lower(hex(SHA256(concat({tenantId:String}, '-event-', toString(t))))), ${kind},
      'claude_code', 'claude-opus-5-5', ${write.latest ? `(t + 1) / 100` : `0`}, ${updatedAt(write)},
      ${attributes(write)}, ${KEEP}
    FROM ${rowsOf(history)}
  `;
}

const INSERTS = {
  trace_summaries: traceSummariesInsert,
  trace_analytics: traceAnalyticsInsert,
  coding_agent_session_events: codingEventsInsert,
} as const;
type SeededTable = keyof typeof INSERTS;
const SEEDED_TABLES = Object.keys(INSERTS) as SeededTable[];

/** Maps `tenant`'s key to it, so a read carrying the key reads that tenant's rows. */
export async function mapLongHistoryTenant({
  harness,
  tenant,
}: {
  harness: LangWatchQLClickHouseHarness;
  tenant: LongHistoryTenant;
}): Promise<void> {
  await harness.admin.insert({
    table: `${harness.factDatabase}.${harness.names.keyMapTable}`,
    format: "JSONEachRow",
    values: [{ KeyHash: tenant.keyHash, TenantId: tenant.tenantId }],
  });
}

/**
 * Provisions the three views as shipped, the access model at the shipped limits and a FINAL twin
 * of `traces`; maps the tenant's key. Returns the twins' database.
 */
export async function provisionLongHistoryViews({
  harness,
}: {
  harness: LangWatchQLClickHouseHarness;
}): Promise<string> {
  const { names, factDatabase: facts } = harness;
  await harness.applyAsAdmin(
    viewProvisioning.setupStatements({
      names,
      sourceDatabase: facts,
      views: VIEWS,
      dedup: SHIPPED_LWQL_DEDUP,
    }),
  );
  await harness.applyAccessModel({
    views: VIEWS,
    sourceDatabase: facts,
    limits: DEFAULT_LWQL_RESOURCE_LIMITS,
  });
  const finalTwins = await provisionFinalTwins({ harness, views: TRACES_VIEW });
  // The harness stops merges on the trace tables; superseded versions must stay unmerged here too.
  await harness.applyAsAdmin([`SYSTEM STOP MERGES ${facts}.coding_agent_session_events`]);
  await mapLongHistoryTenant({ harness, tenant: TENANT });
  return finalTwins;
}

const asDateTime64 = (ms: number) => new Date(ms).toISOString().slice(0, 23).replace("T", " ");

/**
 * Writes both versions of every row of one tenant to `tables` (all three by default), checks
 * counts, returns the seconds. `historyRows` over `historyDays` size the history; RECENT_ROWS stay.
 */
export async function seedLongHistory({
  harness,
  tenantId = TENANT_ID,
  historyRows = HISTORY_ROWS,
  historyDays = HISTORY_DAYS,
  tables = SEEDED_TABLES,
}: {
  harness: LangWatchQLClickHouseHarness;
  tenantId?: string;
  historyRows?: number;
  historyDays?: number;
  tables?: readonly SeededTable[];
}): Promise<number> {
  const facts = harness.factDatabase;
  // One INSERT ... SELECT can outlast the driver's default 30 s on a slow runner.
  const seeder = createClient({
    url: harness.container.getHttpUrl(),
    username: ADMIN_USER,
    password: ADMIN_PASSWORD,
    request_timeout: SEED_TIMEOUT_SECONDS * 1000,
  });
  const now = Date.now();
  const startedAt = performance.now();
  for (const write of VERSIONS) {
    for (const table of tables) {
      await seeder.command({
        query: INSERTS[table]({ facts, write, historyRows, historyDays }),
        query_params: {
          tenantId,
          now: asDateTime64(now),
          historyEnd: asDateTime64(now - 2 * DAY_MS),
        },
        clickhouse_settings: SEED_SETTINGS,
      });
    }
  }
  const seconds = (performance.now() - startedAt) / 1000;
  await seeder.close();

  for (const table of tables) {
    const [row] = await selectRows<{ n: string }>(
      harness.admin,
      `SELECT count() AS n FROM ${facts}.${table} WHERE TenantId = '${tenantId}'`,
    );
    if (Number(row?.n) !== VERSIONS.length * (RECENT_ROWS + historyRows)) {
      throw new Error(`seed wrote ${row?.n} ${table} rows`);
    }
  }
  return seconds;
}
