import { createHash } from "node:crypto";

/**
 * The staged base: the rows a staged delta replaced a table with, kept beside it on the target.
 * After the flip, what shared gained since the last staged delta is its rows now less the base.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { keyPartsOf } from "./organization-copy.parts.ts";
import type { CopyCatalogueTable } from "./organization-copy.plan.ts";
import { markedAsOwn } from "./organization-copy.sql.ts";

/**
 * The tables a catch-up keeps beside a table on the target; the copy plan skips names starting
 * with `_`. `base` holds the rows the last staged delta left. A catch-up builds its rows in
 * `pending`, renames the base to `applying` while it adds them, then to `done`.
 */
export type CopyTableRole = "base" | "pending" | "applying" | "done";

export const COPY_TABLE_ROLES: readonly CopyTableRole[] = ["base", "pending", "applying", "done"];

/** The prefix of one organization's tables of one role on the target. */
export function copyTablePrefix({
  organizationId,
  role = "base",
}: {
  organizationId: string;
  role?: CopyTableRole;
}): string {
  return `_org_copy_${role}_${hashOf(organizationId)}_`;
}

/** The table on the target that says when the organization's full copy began. */
export function copyBeganTable({ organizationId }: { organizationId: string }): string {
  return `_org_copy_began_${hashOf(organizationId)}`;
}

/** How the id of each statement of an organization's copy begins. */
export function copyQueryPrefix({ organizationId }: { organizationId: string }): string {
  return `langwatch-copy-of-${hashOf(organizationId)}-`;
}

function hashOf(organizationId: string): string {
  return createHash("md5").update(organizationId).digest("hex").slice(0, 12);
}

export function stagedBaseOf({
  table,
  organizationId,
  role = "base",
}: {
  table: string;
  organizationId: string;
  role?: CopyTableRole;
}): string {
  return `${copyTablePrefix({ organizationId, role })}${table}`;
}

/** How the shared server's gain since the base is added to a live table. */
export type CatchUpKind =
  /** Rows cancel by Sign: the base rows go in again with the Sign flipped, then shared's rows. */
  | { readonly kind: "negate-sign" }
  /** Sums go in negated from the base, then shared's rows; min and max need no undoing. */
  | { readonly kind: "negate-sums"; readonly sums: readonly string[] }
  /** Only shared's rows the base does not hold, so a view on the table fires once for each. */
  | { readonly kind: "new-rows" };

const AGGREGATE_TYPE = /^(Simple)?AggregateFunction\(\s*(\w+)/;

/** Aggregates whose state a later value can only move one way, so an old row does no harm. */
const MONOTONE_AGGREGATES = new Set(["min", "max", "argMin", "argMax"]);

/** How a table catches up from its base, or null when it cannot. */
export function catchUpKindOf({
  table,
  versionedReplacing,
}: {
  table: CopyCatalogueTable;
  versionedReplacing: boolean;
}): CatchUpKind | null {
  if (table.engine.endsWith("CollapsingMergeTree")) {
    return table.columns.some((column) => column.name === "Sign") ? { kind: "negate-sign" } : null;
  }
  if (table.engine.endsWith("AggregatingMergeTree")) {
    const sums: string[] = [];
    for (const column of table.columns) {
      const match = AGGREGATE_TYPE.exec(column.type);
      if (match === null) continue;
      const [, simple, aggregate = ""] = match;
      if (simple !== undefined && aggregate === "sum") sums.push(column.name);
      else if (!MONOTONE_AGGREGATES.has(aggregate)) return null;
    }
    return { kind: "negate-sums", sums };
  }
  return versionedReplacing ? { kind: "new-rows" } : null;
}

/**
 * How the source's rows reach the target. A pull runs on the target and reads `source` by
 * remote(). A push runs on the source, reads its own table, and writes and reads the target's
 * tables by remote(), for a target that must not or cannot dial the source.
 */
export interface CopyTransport {
  readonly runsOn: "source" | "target";
  /** The source table, as the server that runs the statement reads it. */
  readonly source: string;
  /** What follows INSERT INTO for a table on the target. */
  into(role: "live" | "base" | "pending"): string;
  /** The staged base on the target, as the server that runs the statement reads it. */
  readonly baseRead: string;
  /** The live table on the target, as the server that runs the statement reads it. */
  readonly liveRead: string;
}

/**
 * One statement, run on the target unless `runsOn` says the source. On a Replicated target,
 * `quorum` waits for a majority of replicas and `consistent` reads only what quorum inserts left.
 */
export interface CopyTableStatement {
  query: string;
  runsOn?: "source";
  sync?: boolean;
  /** The catch-up's insert into the live table, run under its pending table's query id. */
  apply?: boolean;
  quorum?: boolean;
  consistent?: boolean;
  /** Reads one row at a time with one thread: no limit but this holds for rows of any size. */
  isRowByRow?: boolean;
  /** The helper table every replica must take part in before the next statement writes it. */
  creates?: "base" | "pending";
  /** The helper table every replica must have before the next statement reads it. */
  fills?: "base" | "pending";
}

/**
 * Statements that replace the organization's rows of `into` with the source's and leave the same
 * rows in the base. The rows land in the base first and go into the live table from there, so both
 * hold one read of the source. The marks of an earlier catch-up go, so the next one starts here.
 */
export function replaceStatements({
  into,
  base,
  marks,
  transport,
  columns,
  where,
  engine,
}: {
  into: string;
  base: string;
  /** The `pending`, `applying` and `done` tables of an earlier catch-up. */
  marks: readonly string[];
  transport: CopyTransport;
  columns: string;
  where: string;
  /** The helper tables' engine, from mergeTreeEngineOf. */
  engine: string;
}): CopyTableStatement[] {
  return [
    ...marks.map((mark) => ({ query: `DROP TABLE IF EXISTS ${mark} SYNC` })),
    {
      query: `CREATE TABLE IF NOT EXISTS ${base} AS ${into} ENGINE = ${engine} ORDER BY tuple()`,
      creates: "base",
    },
    {
      query: markedAsOwn({ command: `DELETE FROM ${base} WHERE ${where}` }),
      sync: true,
    },
    {
      query: `INSERT INTO ${transport.into("base")} (${columns}) SELECT ${columns} FROM ${transport.source} WHERE ${where}`,
      ...runsOnOf(transport),
      quorum: true,
      fills: "base",
    },
    {
      query: `INSERT INTO ${into} (${columns}) SELECT ${columns} FROM ${base} WHERE ${where}`,
      consistent: true,
    },
  ];
}

/**
 * Adds the source's gain since the base to the live table. The rows are built in `pending`, so a
 * failed read changes nothing; the base is `applying` for the one local insert (`apply`), then
 * `done`. A retry skips `done`, and resolves `applying` from the query log by the insert's id.
 */
export function catchUpStatements({
  into,
  base,
  pending,
  applying,
  done,
  transport,
  columns,
  where,
  catchUp,
  keyParts,
  engine,
}: {
  into: string;
  base: string;
  pending: string;
  applying: string;
  done: string;
  transport: CopyTransport;
  /** Quoted column names, in insert order. */
  columns: readonly string[];
  where: string;
  catchUp: CatchUpKind;
  /** Into how many parts the base's rows are cut where they are held in memory. */
  keyParts: number;
  /** The helper tables' engine, from mergeTreeEngineOf. */
  engine: string;
}): CopyTableStatement[] {
  const list = columns.join(", ");
  const build = gainStatements({
    to: "pending",
    into: pending,
    base,
    transport,
    columns,
    where,
    catchUp,
    keyParts,
  });
  return [
    { query: `DROP TABLE IF EXISTS ${pending} SYNC` },
    {
      query: `CREATE TABLE ${pending} AS ${into} ENGINE = ${engine} ORDER BY tuple()`,
      creates: "pending",
    },
    ...build.map((statement) => ({ ...statement, quorum: true, fills: "pending" as const })),
    { query: `RENAME TABLE ${base} TO ${applying}` },
    {
      query: `INSERT INTO ${into} (${list}) SELECT ${list} FROM ${pending}`,
      apply: true,
      consistent: true,
    },
    { query: `RENAME TABLE ${applying} TO ${done}` },
    { query: `TRUNCATE TABLE ${done}` },
    { query: `DROP TABLE ${pending} SYNC` },
  ];
}

/**
 * Adds the source's gain since the base straight to the live table, with no mark of how far it
 * came: for a move, which compares both servers after it and replaces a table that differs.
 */
export function directCatchUpStatements(
  options: Omit<Parameters<typeof gainStatements>[0], "to">,
): CopyTableStatement[] {
  return gainStatements({ ...options, to: "live" });
}

/** What turns the base's rows into the source's, as rows added to the table `to` names. */
function gainStatements({
  to,
  into,
  base,
  transport,
  columns,
  where,
  catchUp,
  keyParts,
}: {
  to: "live" | "pending";
  /** The same table, as the target names it. */
  into: string;
  base: string;
  transport: CopyTransport;
  columns: readonly string[];
  where: string;
  catchUp: CatchUpKind;
  keyParts: number;
}): CopyTableStatement[] {
  const list = columns.join(", ");
  const fromSource = `INSERT INTO ${transport.into(to)} (${list}) SELECT ${list} FROM ${transport.source} WHERE ${where}`;
  if (catchUp.kind === "new-rows") {
    const hash = `cityHash64(${list})`;
    return keyPartsOf({ parts: keyParts, hash }).map((keys) => ({
      query: `${fromSource} AND ${keys} AND ${hash} GLOBAL NOT IN (SELECT ${hash} FROM ${transport.baseRead} WHERE ${where} AND ${keys})`,
      ...runsOnOf(transport),
      consistent: true,
    }));
  }
  return [
    {
      query: `INSERT INTO ${into} (${list}) SELECT ${undoOf({ columns, catchUp })} FROM ${base} WHERE ${where}`,
      consistent: true,
    },
    { query: fromSource, ...runsOnOf(transport) },
  ];
}

/** `runsOn` for a statement that reads the source, absent where the target runs it as the rest. */
export function runsOnOf({ runsOn }: CopyTransport): { runsOn?: "source" } {
  return runsOn === "source" ? { runsOn } : {};
}

/**
 * What a helper table's insert waits for on a Replicated target: a majority of its replicas,
 * counted by the server, or here where the count is known. One replica has none to wait for.
 * One thread writes: a second block sent before the first reached its quorum fails (Code 286).
 */
export function quorumSettingsOf({ targetReplicas }: { targetReplicas: number | undefined }): {
  insert_quorum?: string;
  insert_quorum_parallel?: 0;
  max_insert_threads?: "1";
} {
  if (targetReplicas !== undefined && targetReplicas <= 1) return {};
  return {
    insert_quorum:
      targetReplicas === undefined ? "auto" : String(Math.floor(targetReplicas / 2) + 1),
    insert_quorum_parallel: 0,
    max_insert_threads: "1",
  };
}

/** The query id of the insert that adds a pending table's rows, unique to that table's build. */
export function applyQueryIdOf({ pendingId }: { pendingId: string }): string {
  return `org_copy_apply_${pendingId}`;
}

/** The base's columns, with the ones that cancel a row negated. */
function undoOf({
  columns,
  catchUp,
}: {
  columns: readonly string[];
  catchUp: Exclude<CatchUpKind, { kind: "new-rows" }>;
}): string {
  const negated = new Set(
    catchUp.kind === "negate-sign" ? ["`Sign`"] : catchUp.sums.map((name) => `\`${name}\``),
  );
  return columns.map((column) => (negated.has(column) ? `-${column}` : column)).join(", ");
}
