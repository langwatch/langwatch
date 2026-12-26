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
  /** When a row expires, or null: the live server may have dropped it by then. */
  readonly expiresAt: string | null;
}

/** How many keys of a table lacked their newest row, before and after it was added. */
export interface AddedRows {
  readonly table: string;
  readonly added: number;
  readonly left: number;
}

/**
 * From FROM on: the source's rows the target lacks, `late_key` naming each one's key. A row whose
 * key the target has as new or newer is not lacking: a merge there may have dropped this version.
 */
export function lackingFrom({
  lacking: { key, version, deleted, expiresAt },
  columns,
  tenantColumn,
  transport,
}: {
  lacking: LackingRows;
  /** The columns the rows are read with, quoted. */
  columns: string;
  tenantColumn: string;
  transport: CopyTransport;
}): string {
  // A hash of a NULL is NULL, which equals none.
  const hash = `cityHash64(${key.map((each) => `ifNull(toString(${each}), '')`).join(", ")})`;
  const within = `${quoted({ identifier: tenantColumn })} IN {tenants:Array(String)} AND _partition_id IN {partitions:Array(String)}`;
  const clauses = [
    within,
    ...(expiresAt === null ? [] : [`${expiresAt} > now() + INTERVAL 1 DAY`]),
    ...deleted.map((condition) => `NOT ifNull((${condition}), 0)`),
  ];
  return `FROM (SELECT ${columns}, ${hash} AS late_key, ${version} AS late_version
      FROM ${transport.source} WHERE ${clauses.join(" AND ")}) AS late
    LEFT JOIN (SELECT ${hash} AS live_key, max(${version}) AS live_version
      FROM ${transport.liveRead} WHERE ${within} GROUP BY live_key) AS live
    ON late.late_key = live.live_key
    WHERE live.live_key = 0 OR late.late_version > live.live_version
    SETTINGS join_use_nulls = 0`;
}
