/**
 * From 26.3 a FINAL read limited by time opens every partition unless the statement, the profile or
 * the server says otherwise. Our image says so; a server of the operator's own may not. Older
 * servers refuse the setting's name, so the server is asked first.
 * Spec: specs/clickhouse/id-index-reads.feature
 */

/** The server's own value for the caller; no row where the server does not know the setting. */
export const FINAL_PRUNING_QUERY =
  "SELECT value FROM system.settings WHERE name = 'defer_partition_pruning_after_final'";

/** Skips the partitions outside a FINAL read's time bound, as every server before 26.3 does. */
export const FINAL_PRUNING_SETTINGS = { defer_partition_pruning_after_final: 0 } as const;

export function readsFinal(sql: string): boolean {
  return /\bFINAL\b/i.test(sql);
}

/** Whether {@link FINAL_PRUNING_QUERY}'s answer says a FINAL read opens every partition. */
export function opensEveryPartition(rows: readonly unknown[]): boolean {
  const [row] = rows;
  return typeof row === "object" && row !== null && "value" in row && String(row.value) === "1";
}

/** Whether the server refused a statement for naming a setting it does not know. */
export function isUnknownSettingRefusal(error: unknown): boolean {
  return error instanceof Error && "code" in error && String(error.code) === "115";
}
