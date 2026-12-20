/**
 * The plain MergeTree engine for a table of a database that may be Replicated. In a Replicated
 * database only a Replicated engine's rows reach every replica; DDL alone replicates for the rest.
 * The database supplies the Keeper path and replica name, so the engine takes no arguments.
 */
export function mergeTreeEngineOf({ replicated }: { replicated: boolean }): string {
  return replicated ? "ReplicatedMergeTree()" : "MergeTree()";
}
