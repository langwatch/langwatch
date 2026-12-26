/**
 * Reads of one organization cut into parts, so that no statement needs more memory the more the
 * organization holds: FINAL reads one partition at a time, and a join or a set some of the keys.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";

import { rowsOf } from "./organization-copy.replicas.ts";

/** A set or a join of so many keys takes some 400 MiB, under half of a statement's limit. */
export const KEYS_AT_ONCE = 2_000_000;

/** Limits a statement to the partition of the parameter `partition`. */
export const IN_ONE_PARTITION = "_partition_id = {partition:String}";

interface Read {
  readonly client: Pick<ClickHouseClient, "query">;
  readonly from: string;
  readonly where: string;
  readonly params: Record<string, unknown>;
  readonly settings?: ClickHouseSettings;
}

/** The partitions that hold rows of the filter, in order. It reads the filter's columns alone. */
export async function partitionsWith({ from, where, ...read }: Read): Promise<string[]> {
  const query = `SELECT DISTINCT _partition_id AS id FROM ${from} WHERE ${where} ORDER BY id`;
  return (await rowsOf<{ id: string }>({ ...read, query })).map(({ id }) => id);
}

/**
 * The rows FINAL leaves, partition by partition: FINAL opens every part it reads at once, and one
 * partition has few. A key with a row in two partitions counts in both, on each server alike.
 */
export async function countFinal({ from, where, params, ...read }: Read): Promise<number> {
  let rows = 0;
  for (const partition of await partitionsWith({ ...read, from, where, params })) {
    const query = `SELECT count() AS rows FROM ${from} FINAL WHERE ${where} AND ${IN_ONE_PARTITION}`;
    const [row] = await rowsOf<{ rows: string | number }>({
      ...read,
      query,
      params: { ...params, partition },
    });
    rows += Number(row?.rows ?? 0);
  }
  return rows;
}

/** The rows of the filter as they are stored, with no FINAL. */
export async function countStored({ from, where, ...read }: Read): Promise<number> {
  const query = `SELECT count() AS rows FROM ${from} WHERE ${where}`;
  const [row] = await rowsOf<{ rows: string | number }>({ ...read, query });
  return Number(row?.rows ?? 0);
}

/** Into how many parts to cut a statement that holds the keys of so many rows in memory. */
export function partsFor({ rows, keysAtOnce }: { rows: number; keysAtOnce: number }): number {
  return Math.max(1, Math.ceil(rows / keysAtOnce));
}

/** Conditions that together take each key once, by its hash. */
export function keyPartsOf({ parts, hash }: { parts: number; hash: string }): string[] {
  return Array.from({ length: parts }, (_, part) => `${hash} % ${parts} = ${part}`);
}
