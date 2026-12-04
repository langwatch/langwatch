/**
 * A pushed key map's table engine, and when the one a server holds is swapped: a plain MergeTree
 * in a Replicated database stays local to each replica (hybrid-key-map-spikes, Finding 0).
 * @see specs/lwql/isolation.feature
 */

/** `system.databases.engine` of a database whose replicas share DDL through Keeper. */
const REPLICATED_DATABASE_ENGINE = "Replicated";

export type LwqlKeyMapEngine = "MergeTree" | "ReplicatedMergeTree";

/** The Replicated database supplies the Keeper path and replica macros, so no argument is named. */
export function keyMapEngineFor({
  databaseEngine,
}: {
  databaseEngine: string | undefined;
}): LwqlKeyMapEngine {
  return databaseEngine === REPLICATED_DATABASE_ENGINE ? "ReplicatedMergeTree" : "MergeTree";
}

/**
 * Whether the key map a pushed server holds must be replaced: a PostgreSQL-engine one from postgres
 * mode, or a plain `MergeTree` on a Replicated database. Any other MergeTree family member (such as
 * a server's own `SharedMergeTree`) is kept, so an upgrade never empties a working key map.
 */
export function isKeyMapReplaced({
  existingEngine,
  databaseEngine,
}: {
  /** `system.tables.engine` of the key map; absent where the server holds none yet. */
  existingEngine: string | undefined;
  databaseEngine: string | undefined;
}): boolean {
  if (existingEngine === undefined) return false;
  if (!existingEngine.endsWith("MergeTree")) return true;
  return (
    existingEngine === "MergeTree" && keyMapEngineFor({ databaseEngine }) === "ReplicatedMergeTree"
  );
}
