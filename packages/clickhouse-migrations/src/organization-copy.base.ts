/**
 * The staged base: the rows a staged delta replaced a table with, kept beside it on the target.
 * After the flip, what shared gained since the last staged delta is its rows now less the base.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { createHash } from "node:crypto";

import type { CopyCatalogueTable } from "./organization-copy.plan.ts";

/**
 * The prefix of one organization's base tables on the target; the copy plan skips names starting
 * with `_`. The catch-up drops the base, so a base that exists has not been caught up yet.
 */
export function stagedBasePrefix({ organizationId }: { organizationId: string }): string {
  return `_org_copy_base_${createHash("md5").update(organizationId).digest("hex").slice(0, 12)}_`;
}

export function stagedBaseOf({
  table,
  organizationId,
}: {
  table: string;
  organizationId: string;
}): string {
  return `${stagedBasePrefix({ organizationId })}${table}`;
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

/** Statements that make the base hold exactly the organization's rows of `into` now. */
export function baseRefreshStatements({
  into,
  base,
  columns,
  where,
}: {
  into: string;
  base: string;
  columns: string;
  where: string;
}): { query: string; sync?: boolean }[] {
  return [
    { query: `CREATE TABLE IF NOT EXISTS ${base} AS ${into} ENGINE = MergeTree ORDER BY tuple()` },
    { query: `ALTER TABLE ${base} DELETE WHERE ${where}`, sync: true },
    { query: `INSERT INTO ${base} (${columns}) SELECT ${columns} FROM ${into} WHERE ${where}` },
  ];
}

/** Statements that add shared's gain since the base to the live table, then drop the base. */
export function catchUpStatements({
  into,
  base,
  remote,
  columns,
  where,
  catchUp,
}: {
  into: string;
  base: string;
  remote: string;
  /** Quoted column names, in insert order. */
  columns: readonly string[];
  where: string;
  catchUp: CatchUpKind;
}): { query: string; sync?: boolean }[] {
  const list = columns.join(", ");
  const fromShared = `INSERT INTO ${into} (${list}) SELECT ${list} FROM ${remote} WHERE ${where}`;
  const emptied = { query: `DROP TABLE ${base} SYNC` };
  if (catchUp.kind === "new-rows") {
    const hash = `cityHash64(${list})`;
    return [
      {
        query: `${fromShared} AND ${hash} GLOBAL NOT IN (SELECT ${hash} FROM ${base} WHERE ${where})`,
      },
      emptied,
    ];
  }
  const negated = new Set(
    catchUp.kind === "negate-sign" ? ["`Sign`"] : catchUp.sums.map((name) => `\`${name}\``),
  );
  const undo = columns.map((column) => (negated.has(column) ? `-${column}` : column)).join(", ");
  return [
    { query: `INSERT INTO ${into} (${list}) SELECT ${undo} FROM ${base} WHERE ${where}` },
    { query: fromShared },
    emptied,
  ];
}
