/**
 * The most threads a server lets one statement ask for. A managed service caps `max_threads` by
 * plan size and refuses a statement that names more (Code 452), whatever the statement does.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */

/** Reads the server's own cap on the caller; NULL where it has none. */
export const THREAD_CAP_QUERY = "SELECT max AS cap FROM system.settings WHERE name = 'max_threads'";

/** The cap in {@link THREAD_CAP_QUERY}'s answer; undefined where the server sets none. */
export function threadCapOf(rows: readonly unknown[]): number | undefined {
  const [row] = rows;
  if (typeof row !== "object" || row === null || !("cap" in row)) return undefined;
  const cap = Number(row.cap);
  return Number.isInteger(cap) && cap > 0 ? cap : undefined;
}

/** Whether the server refused a statement for naming a setting outside what the plan allows. */
export function isThreadCapRefusal(error: unknown): boolean {
  return error instanceof Error && "code" in error && String(error.code) === "452";
}

/** The settings with `max_threads` lowered to the cap; one that is lower already is kept. */
export function withinThreadCap({
  settings,
  cap,
}: {
  settings: Record<string, string | number>;
  cap: number | undefined;
}): Record<string, string | number> {
  if (cap === undefined || settings.max_threads === undefined) return settings;
  return Number(settings.max_threads) > cap ? { ...settings, max_threads: cap } : settings;
}
