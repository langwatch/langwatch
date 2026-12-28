/**
 * The rows one server holds and a live one lacks: of a key it does not have, or newer than its own.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { CopyTransport } from "./organization-copy.base.ts";
import { quoted } from "./organization-copy.sql.ts";

/** Which rows of a table may be lacking, and which must stay away. */
export interface LackingRows {
  readonly table: string;
  readonly partitions: readonly string[];
  /** The sorting key, and the column whose highest value is the row that counts. */
  readonly key: readonly string[];
  readonly version: string;
  /** Conditions of the deletes the live server ran: a row that matches one does not come back. */
  readonly deleted: readonly string[];
  /** The source's rows that can be lacking, as a condition; null where any of them can. */
  readonly among: string | null;
  /** When a row expires, or null: the live server may have dropped it by then. */
  readonly expiresAt: string | null;
}

/** Rows the live server deleted and a move added again: they came back, and have to go again. */
export interface ReturnedRows extends Pick<
  LackingRows,
  "table" | "partitions" | "key" | "version"
> {
  /** Conditions of the deletes the live server ran since the switch. */
  readonly deletedSince: readonly string[];
}

/** How many keys of a table lacked their newest row, before and after it was added. */
export interface AddedRows {
  readonly table: string;
  readonly added: number;
  readonly left: number;
}

/** How many keys of a table lack their newest row. */
export interface MissingRows {
  readonly table: string;
  readonly rows: number;
}

/**
 * From FROM on: the source's rows the target lacks, `late_key` naming each one's key. A row whose
 * key the target has as new or newer is not lacking: a merge there may have dropped this version.
 */
export function lackingFrom({
  lacking: { key, version, deleted, expiresAt, among },
  columns,
  tenantColumn,
  transport,
  keys,
}: {
  lacking: LackingRows;
  /** The columns the rows are read with, quoted. */
  columns: string;
  tenantColumn: string;
  transport: CopyTransport;
  /** A condition that takes a part of the keys, the same one on both servers. */
  keys: string;
}): string {
  const hash = hashOf(key);
  const within = `${withinOf(tenantColumn)} AND ${keys}`;
  const rowsAmong = andAmong({ where: within, among });
  const keyColumns = `(${key.join(", ")})`;
  // By the key itself, which the live server has an index for; a hash of it reads every row.
  const ofThem = `${keyColumns} GLOBAL IN (SELECT ${keyColumns} FROM ${transport.source} WHERE ${rowsAmong})`;
  const clauses = [
    rowsAmong,
    ...(expiresAt === null ? [] : [`${expiresAt} > now() + INTERVAL 1 DAY`]),
    ...deleted.map((condition) => `NOT ifNull((${condition}), 0)`),
  ];
  return `FROM (SELECT ${columns}, ${hash} AS late_key, ${version} AS late_version
      FROM ${transport.source} WHERE ${clauses.join(" AND ")}) AS late
    LEFT JOIN (SELECT ${hash} AS live_key, max(${version}) AS live_version
      FROM ${transport.liveRead} WHERE ${among === null ? within : `${within} AND ${ofThem}`}
      GROUP BY live_key) AS live
    ON late.late_key = live.live_key
    WHERE live.live_key = 0 OR late.late_version > live.live_version
    SETTINGS join_use_nulls = 0`;
}

export function andAmong({ where, among }: { where: string; among: string | null }): string {
  return among === null ? where : `${where} AND ${among}`;
}

/** Names one row by its key and its version, in the same way on both servers. */
export function rowNameOf({ key, version }: Pick<LackingRows, "key" | "version">): string {
  return `concat(toString(${hashOf(key)}), ' ', toString(${version}))`;
}

/** The names of the live server's rows that these deletes match and the source holds as well. */
export function returnedQueryOf({
  returned: { key, version, deletedSince },
  tenantColumn,
  transport,
  keys,
}: {
  returned: ReturnedRows;
  tenantColumn: string;
  transport: CopyTransport;
  /** As for the lacking rows. */
  keys: string;
}): string {
  const name = rowNameOf({ key, version });
  const where = `${withinOf(tenantColumn)} AND ${keys} AND ${anyOf(deletedSince)}`;
  return `SELECT DISTINCT late.late_name AS name
    FROM (SELECT ${name} AS late_name FROM ${transport.source} WHERE ${where}) AS late
    INNER JOIN (SELECT ${name} AS live_name FROM ${transport.liveRead} WHERE ${where}) AS live
    ON late.late_name = live.live_name`;
}

export function anyOf(conditions: readonly string[]): string {
  return `(${conditions.map((condition) => `ifNull((${condition}), 0)`).join(" OR ")})`;
}

export function hashOf(key: readonly string[]): string {
  // A hash of a NULL is NULL, which equals none.
  return `cityHash64(${key.map((each) => `ifNull(toString(${each}), '')`).join(", ")})`;
}

export function withinOf(tenantColumn: string): string {
  return `${quoted({ identifier: tenantColumn })} IN {tenants:Array(String)} AND _partition_id IN {partitions:Array(String)}`;
}
