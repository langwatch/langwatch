/**
 * An insert that waits for a majority of replicas, on an organisation's own server. One replica
 * has none to wait for, and there `insert_quorum = 'auto'` waits until it times out (Code 319).
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */

/** The replicas of the server's tables; 0 where none is replicated. */
export const REPLICA_COUNT_QUERY =
  "SELECT toUInt32(max(total_replicas)) AS replicas FROM system.replicas";

type Settings = Record<string, string | number>;

export function namesAutoQuorum(settings: Settings): boolean {
  return settings.insert_quorum === "auto";
}

/** The settings without their quorum where {@link REPLICA_COUNT_QUERY} counts one replica. */
export function withinQuorum({
  settings,
  rows,
}: {
  settings: Settings;
  /** Undefined where the server did not answer: the quorum is then kept. */
  rows: readonly unknown[] | undefined;
}): Settings {
  const row = rows?.[0];
  const isCounted = typeof row === "object" && row !== null && "replicas" in row;
  if (!isCounted || Number(row.replicas) !== 1) return settings;
  const { insert_quorum: _quorum, insert_quorum_parallel: _parallel, ...rest } = settings;
  return rest;
}
