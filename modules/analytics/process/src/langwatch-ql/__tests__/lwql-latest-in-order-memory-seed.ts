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

const TENANT_ID = "latest-in-order-memory";
export const TENANT = {
  tenantId: TENANT_ID,
  keyHash: LangWatchQLCapabilityService.create().tenantCapability({
    secret: `raw-lwql-key-${TENANT_ID}-DO-NOT-LOG`,
  }),
};

/** Rows inside the day the reads ask for: under their LIMIT 100, so each read scans to the end. */
export const RECENT_ROWS = 50;
/** Rows over the 182 days that end two days ago: about 26 weekly partitions. */
export const HISTORY_ROWS = 30_000;
/** Bytes of each trace's input, output and attributes blob. */
export const PAYLOAD_BYTES = 2_048;
/** How long one seed insert may take before the driver gives up on a slow runner. */
const SEED_TIMEOUT_SECONDS = 120;

const DAY_MS = 86_400_000;
const HISTORY_MS = 182 * DAY_MS;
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

export const traceIdOf = (t: number) => createHash("md5").update(`${TENANT_ID}-${t}`).digest("hex");
export const recordIdOf = (t: number) =>
  createHash("sha256").update(`${TENANT_ID}-event-${t}`).digest("hex");
/** What a row's latest version carries, so a read can tell it from the superseded one. */
export const latestDurationOf = (t: number) => 1_000 + t;
export const latestAgentOf = (t: number) => `agent-${t % AGENTS}`;
export const latestCostOf = (t: number) => (t + 1) / 100;

/** Row t: the first RECENT_ROWS ten minutes apart before now, the rest spread over the history. */
const ROWS = `(
  SELECT number AS t,
    if(t < ${RECENT_ROWS},
      toDateTime64({now:DateTime64(3)}, 3) - toIntervalMinute(10 * (t + 1)),
      toDateTime64({historyEnd:DateTime64(3)}, 3)
        - toIntervalMillisecond(intDiv(greatest(toInt64(t) - ${RECENT_ROWS}, 0) * ${HISTORY_MS}, ${HISTORY_ROWS}))) AS occ
  FROM numbers(${RECENT_ROWS + HISTORY_ROWS})
)`;

const traceId = `lower(hex(MD5(concat({tenantId:String}, '-', toString(t)))))`;
const updatedAt = ({ version }: Write) => `occ + toIntervalMinute(${version})`;
const duration = ({ latest }: Write) => (latest ? `1000 + t` : `1`);
const agent = ({ latest }: Write) =>
  latest ? `concat('agent-', toString(t % ${AGENTS}))` : `'stale'`;
const payload = (tag: string) => `concat(${traceId}, ':', repeat('${tag}', ${PAYLOAD_BYTES}))`;
const attributes = (write: Write) =>
  `map('langwatch.origin', 'application', 'laze.agent.name', ${agent(write)}, 'app.context', ${payload("a")})`;

function traceSummariesInsert({ facts, write }: { facts: string; write: Write }): string {
  return `
    INSERT INTO ${facts}.trace_summaries (ProjectionId, TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, TotalDurationMs, Attributes, ComputedInput, ComputedOutput, _retention_days)
    SELECT ${traceId}, {tenantId:String}, ${traceId}, '${write.version}', occ, occ, ${updatedAt(write)},
      concat('agent-', toString(t % 40)), ${duration(write)}, ${attributes(write)},
      ${payload("i")}, ${payload("o")}, ${KEEP}
    FROM ${ROWS}
  `;
}

function traceAnalyticsInsert({ facts, write }: { facts: string; write: Write }): string {
  return `
    INSERT INTO ${facts}.trace_analytics (TenantId, TraceId, Version, OccurredAt, CreatedAt, UpdatedAt, TraceName, Origin, TotalDurationMs, HasError, Attributes, _retention_days)
    SELECT {tenantId:String}, ${traceId}, '${write.version}', occ, occ, ${updatedAt(write)},
      concat('agent-', toString(t % 40)), 'application', ${duration(write)}, false,
      ${attributes(write)}, ${KEEP}
    FROM ${ROWS}
  `;
}

/**
 * Recent rows are model calls in five sessions that declare nothing, so each keeps its stored
 * Attributes. Older sessions hold 50 events, a prompt and a declaration carrying the blob in ten.
 */
function codingEventsInsert({ facts, write }: { facts: string; write: Write }): string {
  const olderKind = `multiIf(t % 10 = 0, 'user_prompt', t % 10 = 1, 'prompt_attributes_declared', 'model_call')`;
  const kind = `if(t < ${RECENT_ROWS}, 'model_call', ${olderKind})`;
  return `
    INSERT INTO ${facts}.coding_agent_session_events (TenantId, SessionId, TimeUnixMs, RecordId, EventKind, Agent, Model, CostUsd, UpdatedAt, Attributes, _retention_days)
    SELECT {tenantId:String},
      if(t < ${RECENT_ROWS}, concat('recent-session-', toString(t % 5)), concat('session-', toString(intDiv(t, 50)))),
      occ, lower(hex(SHA256(concat({tenantId:String}, '-event-', toString(t))))), ${kind},
      'claude_code', 'claude-opus-5-5', ${write.latest ? `(t + 1) / 100` : `0`}, ${updatedAt(write)},
      ${attributes(write)}, ${KEEP}
    FROM ${ROWS}
  `;
}

const SEEDED_TABLES = ["trace_summaries", "trace_analytics", "coding_agent_session_events"];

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
  await harness.admin.insert({
    table: `${facts}.${names.keyMapTable}`,
    format: "JSONEachRow",
    values: [{ KeyHash: TENANT.keyHash, TenantId: TENANT.tenantId }],
  });
  return finalTwins;
}

const asDateTime64 = (ms: number) => new Date(ms).toISOString().slice(0, 23).replace("T", " ");

/** Writes both versions of every row to the three tables, checks counts, returns the seconds. */
export async function seedLongHistory({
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
    request_timeout: SEED_TIMEOUT_SECONDS * 1000,
  });
  const now = Date.now();
  const startedAt = performance.now();
  for (const write of VERSIONS) {
    for (const query of [
      traceSummariesInsert({ facts, write }),
      traceAnalyticsInsert({ facts, write }),
      codingEventsInsert({ facts, write }),
    ]) {
      await seeder.command({
        query,
        query_params: {
          tenantId: TENANT_ID,
          now: asDateTime64(now),
          historyEnd: asDateTime64(now - 2 * DAY_MS),
        },
        clickhouse_settings: SEED_SETTINGS,
      });
    }
  }
  const seconds = (performance.now() - startedAt) / 1000;
  await seeder.close();

  for (const table of SEEDED_TABLES) {
    const [row] = await selectRows<{ n: string }>(
      harness.admin,
      `SELECT count() AS n FROM ${facts}.${table} WHERE TenantId = '${TENANT_ID}'`,
    );
    if (Number(row?.n) !== VERSIONS.length * (RECENT_ROWS + HISTORY_ROWS)) {
      throw new Error(`seed wrote ${row?.n} ${table} rows`);
    }
  }
  return seconds;
}
