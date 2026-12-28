/**
 * The local key map of a managed ClickHouse: a copy of the key rows its PostgreSQL-engine table
 * reads, so a run over ClickHouse rows opens no PostgreSQL connection (ADR-200).
 * @see specs/lwql/isolation.feature
 */
import { LWQL_PROJECT_KEYS_VIEW } from "../features/provisioning/rules/lwql-scoped-view.rules.ts";
import { assertSafeIdentifier, clickHouseLiteral } from "./langwatch-ql-sql-literal.rules.ts";
import { keyMapEngineFor } from "./lwql-pushed-key-map-engine.rules.ts";

/** Beside the PostgreSQL-engine one, which it is filled from: a mode switch moves policies only. */
export const LWQL_LOCAL_KEY_MAP_TABLE = "lwql_project_keys_local";

/** Projects one statement names at most. */
export const LWQL_LOCAL_KEY_MAP_PAGE_SIZE = 1_000;

function tablesOf(database: string): { local: string; postgres: string } {
  const name = assertSafeIdentifier({ value: database, role: "database" });
  return {
    local: `${name}.${LWQL_LOCAL_KEY_MAP_TABLE}`,
    postgres: `${name}.${LWQL_PROJECT_KEYS_VIEW}`,
  };
}

function idList(projectIds: readonly string[]): string {
  return projectIds.map((id) => clickHouseLiteral(id)).join(", ");
}

/**
 * One row counts per project, the last one copied, so a changed key takes the place of the old one
 * and a project copied twice counts once. Every read that decides access needs `FINAL`.
 */
export function localKeyMapTableStatement({
  database,
  databaseEngine,
}: {
  database: string;
  /** `system.databases.engine`; a Replicated database replicates the table. */
  databaseEngine: string | undefined;
}): string {
  const engine = keyMapEngineFor({ databaseEngine }).replace("MergeTree", "ReplacingMergeTree");
  return (
    `CREATE TABLE IF NOT EXISTS ${tablesOf(database).local} ` +
    `(KeyHash String, TenantId String, CopiedAt DateTime64(6, 'UTC')) ` +
    `ENGINE = ${engine}(CopiedAt) ORDER BY TenantId`
  );
}

/**
 * Copies every key row the local map lacks or holds with another hash. `now64` is read before
 * PostgreSQL is, so of two copies that overlap around a changed key the older row can win. No run
 * carries the old hash any more, and the first refused run with the new one copies it again.
 */
export function fillLocalKeyMapStatement({ database }: { database: string }): string {
  const { local, postgres } = tablesOf(database);
  return (
    `INSERT INTO ${local} (KeyHash, TenantId, CopiedAt) ` +
    `SELECT KeyHash, TenantId, now64(6) FROM ${postgres} ` +
    `WHERE (TenantId, KeyHash) NOT IN (SELECT TenantId, KeyHash FROM ${local} FINAL)`
  );
}

/** Copies the named projects' rows; PostgreSQL gets the id list and reads those rows alone. */
export function copyLocalKeysStatement({
  database,
  projectIds,
}: {
  database: string;
  projectIds: readonly string[];
}): string {
  const { local, postgres } = tablesOf(database);
  return (
    `INSERT INTO ${local} (KeyHash, TenantId, CopiedAt) ` +
    `SELECT KeyHash, TenantId, now64(6) FROM ${postgres} ` +
    `WHERE TenantId IN (${idList(projectIds)})`
  );
}

/** The projects the local map holds and PostgreSQL no longer shows this server's login. */
export function goneFromLocalKeyMapSql({ database }: { database: string }): string {
  const { local, postgres } = tablesOf(database);
  return (
    `SELECT DISTINCT TenantId FROM ${local} ` +
    `WHERE TenantId NOT IN (SELECT TenantId FROM ${postgres}) ORDER BY TenantId`
  );
}

/**
 * Removes the named projects' rows. By name, since a replicated delete may not read another table;
 * waits for the replica it runs on, so one that is down does not stop the upgrade.
 */
export function removeLocalKeysStatement({
  database,
  projectIds,
}: {
  database: string;
  projectIds: readonly string[];
}): string {
  return (
    `DELETE FROM ${tablesOf(database).local} WHERE TenantId IN (${idList(projectIds)}) ` +
    `SETTINGS lightweight_deletes_sync = 1`
  );
}
