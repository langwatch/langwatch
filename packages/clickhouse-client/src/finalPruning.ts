/**
 * From 26.3 a FINAL read limited by time opens every partition by default. Our image turns that
 * off; another server may not, and an older one refuses the setting's name, so it is asked first.
 * Spec: specs/clickhouse/id-index-reads.feature
 */

export const FINAL_PRUNING_SETTING = "defer_partition_pruning_after_final";

/** The server's own value for the caller; no row where it may not or cannot be changed. */
export const FINAL_PRUNING_QUERY = `SELECT value FROM system.settings WHERE name = '${FINAL_PRUNING_SETTING}' AND readonly = 0`;

/** How long a server that does not know the setting is not asked again: an upgrade may bring it. */
export const FINAL_PRUNING_ASK_AGAIN_MS = 5 * 60_000;

/** Skips the partitions outside a FINAL read's time bound, as every server before 26.3 does. */
export const FINAL_PRUNING_SETTINGS = { [FINAL_PRUNING_SETTING]: 0 } as const;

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
