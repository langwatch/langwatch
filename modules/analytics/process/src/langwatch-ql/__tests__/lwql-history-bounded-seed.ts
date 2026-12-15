/**
 * Two tenants in every ClickHouse source the catalog reads: the same 500 rows in the hour before
 * a fixed anchor, then 1,000 rows a day for 30 or 300 days, built from the columns manifest.
 * @see specs/lwql/dedup-floor.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";

import {
  type ColumnsManifestColumn,
  columnsManifestTable,
  LWQL_COLUMNS_MANIFEST,
} from "../../rules/lwql-columns-manifest.rules.ts";
import { TENANT_COLUMN } from "../../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  type LangWatchQLClickHouseHarness,
  type LangWatchQLTenantFixture,
  selectRows,
  TENANT_A,
  TENANT_B,
} from "./lwql-clickhouse-harness.ts";
import { mapConcurrently } from "./lwql-concurrent-reads.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();

/** Rows in the hour before the anchor, the same for both tenants. */
export const RECENT_ROWS = 500;
/** History rows a day, before that hour. */
export const ROWS_PER_DAY = 1_000;
/** The age the longer history's oldest row must reach, or the seed proves nothing. */
export const MIN_LONG_HISTORY_DAYS = 290;
/** Keys half the rows share: each has a version in every week of the history. */
const ENTITIES = 50;
/** The one wide column each row carries: bytes read and memory follow the history. */
const PAYLOAD_BYTES = 1_024;
const SEED_TIMEOUT_SECONDS = 600;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** A seeded tenant: the key its reads carry and the days of history it holds. */
export interface HistoryTenant {
  readonly name: "short" | "long";
  readonly fixture: LangWatchQLTenantFixture;
  readonly days: number;
}

export const SHORT_HISTORY: HistoryTenant = { name: "short", fixture: TENANT_A, days: 30 };
export const LONG_HISTORY: HistoryTenant = { name: "long", fixture: TENANT_B, days: 300 };
export const HISTORY_TENANTS = [SHORT_HISTORY, LONG_HISTORY] as const;

/** A view's source as seeded: its raw rows per tenant, every version counted. */
export interface SeededSource {
  readonly short: number;
  readonly long: number;
}

const ANCHOR = "{anchor:DateTime64(3, 'UTC')}";
/** Row t: the first RECENT_ROWS spread over the hour before the anchor, the rest 1,000 a day. */
const SEED_TIME =
  `if(seed_t < ${RECENT_ROWS}, ` +
  `${ANCHOR} - toIntervalMillisecond(${HOUR_MS / RECENT_ROWS} * (seed_t + 1)), ` +
  `${ANCHOR} - toIntervalHour(1) - ` +
  `toIntervalMillisecond(${DAY_MS / ROWS_PER_DAY} * (toInt64(seed_t) - ${RECENT_ROWS - 1})))`;
const ENTITY_OR_ROW =
  `if(seed_t % 2 = 0, toString(seed_t), ` +
  `concat('entity-', toString(intDiv(seed_t, 2) % ${ENTITIES})))`;
/** Every key column, in every table, from one expression: a join's two sides always match. */
const KEY = `lower(hex(MD5(concat({tenant:String}, '-', ${ENTITY_OR_ROW}))))`;
/**
 * A sort-key column ahead of the tenant's, such as an organisation: one value per tenant, as in
 * production. A value per row would keep the tenant's own index from pruning the other's rows.
 */
const TENANT_KEY = "lower(hex(MD5(concat({tenant:String}, '-tenant'))))";

/**
 * Ten events a session, oldest last: a prompt, three declarations, then six model calls the
 * newest declaration governs. Offset by five, so one session straddles the hour's start.
 */
const POSITION = "(seed_t + 5) % 10";
const DECLARING = `${POSITION} IN (6, 7, 8)`;

/**
 * The values a view's WHERE, its join's ON, its join probe or a materialised view's WHERE needs,
 * per source table. A budget debit totals by its minute only in a MINUTE window.
 */
const HINTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  gateway_budget_ledger_events: { Status: "'success'", Window: "'MINUTE'" },
  stored_spans: { SpanName: "'claude_code.tool'" },
  log_records: { EventName: "'api_request_body'", ProviderSessionId: KEY },
  coding_agent_session_events: {
    SessionId:
      `lower(hex(MD5(concat({tenant:String}, '-session-', ` +
      `toString(intDiv(seed_t + 5, 10))))))`,
    EventKind:
      `multiIf(${POSITION} = 9, 'user_prompt', ${POSITION} = 7, 'prompt_attributes_declared', ` +
      `${DECLARING}, 'attributes_declared', 'model_call')`,
    Attributes:
      `if(${DECLARING}, map('lwql.seed.declared', toString(seed_t)), ` +
      `CAST(map(), 'Map(String, String)'))`,
  },
};

/** Wide rows: one insert thread and bounded blocks keep the seed's own memory small. */
const SEED_SETTINGS = {
  max_threads: 1,
  max_insert_threads: "1",
  max_block_size: "65536",
  min_insert_block_size_rows: "65536",
  min_insert_block_size_bytes: "0",
  // A daily-partitioned source spans 300 partitions in one insert.
  max_partitions_per_insert_block: "1000",
  // Left on, a replacing source keeps one row per key of each block: the long-lived keys would
  // lose every version but a block's last, and with it the history a keyed twin must read.
  optimize_on_insert: 0,
} as const;

/** `type` without the wrappers that do not change what its value is. */
function baseType(type: string): string {
  const wrapped = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(type);
  if (wrapped?.[1]) return baseType(wrapped[1]);
  const simple = /^SimpleAggregateFunction\(\s*\w+\s*,\s*(.*)\)$/.exec(type);
  return simple?.[1] ? baseType(simple[1]) : type;
}

const isInteger = (type: string): boolean => /^U?Int\d+$/.test(baseType(type));
const isDateLike = (type: string): boolean => baseType(type).startsWith("Date");

/**
 * `instant` as a column of `type` holds it: epoch milliseconds in a 64-bit integer (eventing's
 * time columns), a YYYYMM month in a 32-bit one (simulation_run_metrics_rollup.PartitionMonth).
 */
export function instantAs({ type, instant }: { type: string; instant: string }): string {
  const base = baseType(type);
  if (/^U?Int64$/.test(base)) return `toUnixTimestamp64Milli(${instant})`;
  // As a caller writes a month: toYYYYMM is not a function LangWatchQL lets it call.
  if (/^U?Int32$/.test(base)) return `toYear(${instant}) * 100 + toMonth(${instant})`;
  if (base === "Date" || base === "Date32") return `toDate(${instant})`;
  return instant;
}

/** A column of `type` as a date, so the oldest row's age can be read whatever its type. */
function asDate({ type, column }: { type: string; column: string }): string {
  const base = baseType(type);
  if (/^U?Int64$/.test(base)) return `fromUnixTimestamp64Milli(toInt64(${column}))`;
  if (/^U?Int32$/.test(base)) {
    return `toDateTime64(makeDate(intDiv(${column}, 100), ${column} % 100, 1), 3)`;
  }
  return `toDateTime64(${column}, 3)`;
}

/** A version that rises with the row's time, so a key's newest row is always its survivor. */
function versionValue({ type, version }: { type: string; version: number }): string | undefined {
  const base = baseType(type);
  if (base.startsWith("DateTime64")) return `seed_time + toIntervalMillisecond(${version})`;
  if (base.startsWith("DateTime")) return `toDateTime(seed_time) + toIntervalSecond(${version})`;
  if (/^U?Int64$/.test(base)) return `toUnixTimestamp64Milli(seed_time) * 10 + ${version}`;
  if (/^U?Int32$/.test(base)) return `toUnixTimestamp(seed_time) + ${version}`;
  if (isInteger(type)) return `${version}`;
  if (base === "String") return `toString(toUnixTimestamp64Milli(seed_time) * 10 + ${version})`;
  return undefined;
}

function keyValue({ type, key }: { type: string; key: string }): string | undefined {
  const base = baseType(type);
  if (base === "String") return key;
  const fixed = /^FixedString\((\d+)\)$/.exec(base);
  if (fixed) return `substring(${key}, 1, ${fixed[1]})`;
  return isInteger(type) ? `cityHash64(${key})` : undefined;
}

function payloadValue(type: string): string | undefined {
  const payload = `repeat('h', ${PAYLOAD_BYTES})`;
  if (type === "String") return payload;
  if (/^Map\((?:LowCardinality\(String\)|String), String\)$/.test(type)) {
    return `map('lwql.seed.payload', ${payload})`;
  }
  return undefined;
}

/** The version and sign columns an engine collapses on, from `system.tables.engine_full`. */
function engineColumns(engineFull: string): { version?: string; sign?: string } {
  const match = /^(\w*)MergeTree\(([^)]*)\)/.exec(engineFull);
  const args = (match?.[2] ?? "")
    .split(",")
    .map((arg) => arg.trim())
    .filter((arg) => /^\w+$/.test(arg));
  const family = match?.[1] ?? "";
  if (family.endsWith("VersionedCollapsing")) return { sign: args[0], version: args[1] };
  if (family.endsWith("Collapsing")) return { sign: args[0] };
  if (family.endsWith("Replacing")) return { version: args[0] };
  return {};
}

/** What the server knows that the manifest does not: engines, computed columns, MV wiring. */
async function serverFacts({ harness }: { harness: LangWatchQLClickHouseHarness }) {
  const facts = harness.factDatabase;
  const tables = await selectRows<{
    name: string;
    engine: string;
    engine_full: string;
    create_table_query: string;
  }>(
    harness.admin,
    `SELECT name, engine, engine_full, create_table_query FROM system.tables ` +
      `WHERE database = '${facts}'`,
  );
  const computed = await selectRows<{ table: string; name: string }>(
    harness.admin,
    `SELECT table, name FROM system.columns WHERE database = '${facts}' ` +
      `AND default_kind IN ('MATERIALIZED', 'ALIAS')`,
  );
  const relation = (pattern: RegExp, query: string) => pattern.exec(query)?.[1];
  const materialised = tables.flatMap((table) => {
    if (table.engine !== "MaterializedView") return [];
    const target = relation(/\sTO\s+(?:`?\w+`?\.)?`?(\w+)`?/, table.create_table_query);
    const source = relation(/\sFROM\s+(?:`?\w+`?\.)?`?(\w+)`?/, table.create_table_query);
    return target && source ? [{ source, target }] : [];
  });
  return {
    engineOf: new Map(tables.map((table) => [table.name, table.engine_full])),
    computed: new Set(computed.map((column) => `${column.table}.${column.name}`)),
    materialised,
  };
}

function tablesRead(view: LangWatchQLViewDefinition): string[] {
  const { join } = view;
  return [
    view.sourceTable,
    ...(join ? [join.table] : []),
    ...(join?.filled ? [join.filled.table] : []),
  ];
}

/** The columns of `table` the views give a part: its tenant, times, versions and signs. */
function rolesOf({
  table,
  views,
  engineFull,
}: {
  table: string;
  views: readonly LangWatchQLViewDefinition[];
  engineFull: string;
}) {
  const reading = views.filter((view) => view.sourceTable === table);
  const joining = views.flatMap((view) => (view.join?.table === table ? [view.join] : []));
  const physical = (view: LangWatchQLViewDefinition, name: string | undefined) =>
    name === undefined ? [] : [catalogShapes.physicalColumn(view, name)];
  const engine = engineColumns(engineFull);
  return {
    tenant: reading[0]?.tenantColumn ?? joining[0]?.tenantColumn ?? TENANT_COLUMN,
    time: new Set(reading.flatMap((view) => physical(view, view.timeColumn))),
    version: new Set([
      ...reading.flatMap((view) => physical(view, view.dedup.versionColumn)),
      ...(engine.version ? [engine.version] : []),
    ]),
    sign: new Set([
      ...reading.flatMap((view) => physical(view, view.dedup.signColumn)),
      ...(engine.sign ? [engine.sign] : []),
    ]),
  };
}

type Roles = ReturnType<typeof rolesOf>;

function valueOf({
  column,
  roles,
  sortKey,
  version,
}: {
  column: ColumnsManifestColumn;
  roles: Roles;
  /** The table's sorting key, in order. */
  sortKey: readonly string[];
  version: number;
}): string | undefined {
  const { name, type } = column;
  if (name === roles.tenant) return "{tenant:String}";
  if (name === "_retention_days") return "0";
  if (roles.sign.has(name)) return "1";
  if (roles.version.has(name)) return versionValue({ type, version });
  // A nullable time is left NULL unless a view reads it: a set DeletedAt would hide the row.
  const isTime = roles.time.has(name) || (isDateLike(type) && !type.startsWith("Nullable"));
  if (isTime) return instantAs({ type, instant: "seed_time" });
  if (!sortKey.includes(name)) return undefined;
  const isAheadOfTenant = sortKey.indexOf(name) < sortKey.indexOf(roles.tenant);
  return keyValue({ type, key: isAheadOfTenant ? TENANT_KEY : KEY });
}

/** One version's insert into `table`, for one tenant's history: one INSERT ... SELECT. */
function insertStatement({
  facts,
  table,
  roles,
  computed,
  version,
  rows,
}: {
  facts: string;
  table: string;
  roles: Roles;
  computed: ReadonlySet<string>;
  version: number;
  rows: number;
}): string {
  const manifest = columnsManifestTable(LWQL_COLUMNS_MANIFEST, table);
  const sortKey = manifest.sortingKey.split(",").map((column) => column.trim());
  const hints = HINTS[table] ?? {};
  const insertable = manifest.columns.filter((column) => !computed.has(`${table}.${column.name}`));
  const entries = insertable.flatMap((column): [string, string][] => {
    const value = hints[column.name] ?? valueOf({ column, roles, sortKey, version });
    return value === undefined ? [] : [[column.name, value]];
  });
  const assigned = new Set(entries.map(([name]) => name));
  const wide = insertable.find(
    (column) =>
      !assigned.has(column.name) && !sortKey.includes(column.name) && payloadValue(column.type),
  );
  const payload = wide ? payloadValue(wide.type) : undefined;
  if (wide && payload) entries.push([wide.name, payload]);
  return (
    `INSERT INTO ${facts}.${table} (${entries.map(([name]) => `\`${name}\``).join(", ")})\n` +
    `SELECT ${entries.map(([, value]) => value).join(",\n  ")}\n` +
    `FROM (SELECT number AS seed_t, ${SEED_TIME} AS seed_time FROM numbers(${rows}))`
  );
}

const asInstant = (ms: number) => new Date(ms).toISOString().slice(0, 23).replace("T", " ");

/**
 * Seeds both tenants into every table `views` read, with merges stopped first so each version
 * stays its own part. A table a materialised view fills is left to it, from its seeded source.
 * Returns each view's source rows per tenant; throws on a short history.
 */
export async function seedHistory({
  harness,
  views,
  anchorMs,
}: {
  harness: LangWatchQLClickHouseHarness;
  views: readonly LangWatchQLViewDefinition[];
  anchorMs: number;
}): Promise<Map<string, SeededSource>> {
  const facts = harness.factDatabase;
  const server = await serverFacts({ harness });
  const read = new Set(views.flatMap(tablesRead));
  const targets = new Set(server.materialised.map(({ target }) => target));
  const fedBy = server.materialised.flatMap(({ source, target }) =>
    read.has(target) ? [source] : [],
  );
  const written = [...new Set([...read, ...fedBy])].filter((table) => !targets.has(table));
  const filled = server.materialised.flatMap(({ source, target }) =>
    written.includes(source) ? [target] : [],
  );
  const emptied = [...new Set([...read, ...written, ...filled])];
  await harness.applyAsAdmin(
    emptied.flatMap((table) => [
      `SYSTEM STOP MERGES ${facts}.${table}`,
      `TRUNCATE TABLE ${facts}.${table}`,
    ]),
  );

  // One INSERT ... SELECT can outlast the driver's default 30 s on a slow runner.
  const seeder = createClient({
    url: harness.container.getHttpUrl(),
    username: ADMIN_USER,
    password: ADMIN_PASSWORD,
    request_timeout: SEED_TIMEOUT_SECONDS * 1000,
  });
  try {
    await mapConcurrently({
      items: written,
      limit: 2,
      run: async (table) => {
        const manifest = columnsManifestTable(LWQL_COLUMNS_MANIFEST, table);
        const engineFull = server.engineOf.get(table) ?? "";
        const roles = rolesOf({ table, views, engineFull });
        // Each version its own insert, the newer last, so neither is merged into the other.
        const versions = /Replacing|Collapsing/.test(manifest.engine) ? [1, 2] : [1];
        for (const version of versions) {
          for (const tenant of HISTORY_TENANTS) {
            await seeder.command({
              query: insertStatement({
                facts,
                table,
                roles,
                computed: server.computed,
                version,
                rows: RECENT_ROWS + tenant.days * ROWS_PER_DAY,
              }),
              query_params: { tenant: tenant.fixture.tenantId, anchor: asInstant(anchorMs) },
              clickhouse_settings: SEED_SETTINGS,
            });
          }
        }
      },
    });
    return await seededSources({ seeder, facts, views, anchorMs });
  } finally {
    await seeder.close();
  }
}

/** Each view's source rows per tenant, after checking the longer history is long enough. */
async function seededSources({
  seeder,
  facts,
  views,
  anchorMs,
}: {
  seeder: ClickHouseClient;
  facts: string;
  views: readonly LangWatchQLViewDefinition[];
  anchorMs: number;
}): Promise<Map<string, SeededSource>> {
  const sources = new Map<string, SeededSource>();
  for (const view of views) {
    if (view.timeColumn === undefined) throw new Error(`${view.name} has no time column`);
    const time = catalogShapes.physicalColumn(view, view.timeColumn);
    const source = columnsManifestTable(LWQL_COLUMNS_MANIFEST, view.sourceTable);
    const type = source.columns.find((column) => column.name === time)?.type;
    if (type === undefined) throw new Error(`${view.sourceTable} has no column ${time}`);
    const counts: Record<string, { rows: number; days: number }> = {};
    for (const tenant of HISTORY_TENANTS) {
      const result = await seeder.query({
        query:
          `SELECT count() AS rows, ` +
          `dateDiff('day', min(${asDate({ type, column: time })}), ${ANCHOR}) AS days ` +
          `FROM ${facts}.${view.sourceTable} ` +
          `WHERE \`${view.tenantColumn ?? TENANT_COLUMN}\` = {tenant:String}`,
        query_params: { tenant: tenant.fixture.tenantId, anchor: asInstant(anchorMs) },
        format: "JSONEachRow",
      });
      const [row] = await result.json<{ rows: string; days: string }>();
      counts[tenant.name] = { rows: Number(row?.rows), days: Number(row?.days) };
    }
    const short = counts.short ?? { rows: 0, days: 0 };
    const long = counts.long ?? { rows: 0, days: 0 };
    if (long.days < MIN_LONG_HISTORY_DAYS || !(long.rows > short.rows)) {
      throw new Error(
        `${view.name}: the seed left ${view.sourceTable} with ${short.rows} and ${long.rows} ` +
          `rows, the longer history's oldest ${long.days} days old`,
      );
    }
    sources.set(view.name, { short: short.rows, long: long.rows });
  }
  return sources;
}
