/**
 * What LangWatchQL does differently on an organisation's managed ClickHouse, declared by
 * `CLICKHOUSE_SERVER_KIND__<label>__<orgId>=managed` (ADR-200).
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import type { ClickHouseServerKind } from "@langwatch/clickhouse-client";

/** The prefix a self-run server declares in `custom_settings_prefixes`. */
export const LWQL_SELF_RUN_SETTING_PREFIX = "custom_";

/**
 * The tenant setting on a managed server. ClickHouse accepts the `SQL_` prefix with no server
 * configuration, and a managed service takes none. `SQL_langwatch_` is the app client's own.
 */
export const LWQL_MANAGED_TENANT_SETTING = "SQL_api_key_hash";

/**
 * The tenant setting a private server's profile, row policies and queries all name: one answer
 * for the provisioning and the executor, so a policy never reads a setting no query sends.
 */
export function privateTenantSettingOf({
  shared,
  serverKind,
}: {
  /** The shared server's name for it. */
  shared: string;
  serverKind: ClickHouseServerKind;
}): string {
  return serverKind === "managed" ? LWQL_MANAGED_TENANT_SETTING : shared;
}

/**
 * The system tables that hold other users' work: their statements with other projects' key hashes,
 * and in `mutations` the text of a delete, which names a project. A managed service lets a user
 * with no grant read them; a self-run server refuses that itself.
 */
export const LWQL_MANAGED_HIDDEN_SYSTEM_TABLES = [
  "asynchronous_insert_log",
  "asynchronous_inserts",
  "crash_log",
  "distributed_ddl_queue",
  "error_log",
  "errors",
  "mutations",
  "opentelemetry_span_log",
  "part_log",
  "processes",
  "query_cache",
  "query_log",
  "query_thread_log",
  "query_views_log",
  "session_log",
  "text_log",
  "trace_log",
  "user_processes",
  "user_query_log",
] as const;

/** A log whose columns an upgrade changed keeps its old rows as `<name>_<n>`. */
export const LWQL_RENAMED_SYSTEM_TABLES_SQL =
  "SELECT name FROM system.tables WHERE database = 'system' AND match(name, '_[0-9]+$') ORDER BY name";

/** Every system table to hide: the listed ones and each renamed copy of one, by name. */
export function hiddenSystemTablesOf({ renamed }: { renamed: readonly string[] }): string[] {
  const hidden: ReadonlySet<string> = new Set(LWQL_MANAGED_HIDDEN_SYSTEM_TABLES);
  return [...hidden, ...renamed.filter((name) => hidden.has(name.replace(/_\d+$/, "")))];
}

/** A row policy's name on a managed server, where each reader has policies of its own. */
export function policyNameOfReader({ reader, name }: { reader: string; name: string }): string {
  return `${reader}_${name}`;
}

/** Whether some server accepts the setting: the declared prefix, or the managed one's name. */
export function isAcceptedTenantSetting(name: string): boolean {
  return name.startsWith(LWQL_SELF_RUN_SETTING_PREFIX) || name === LWQL_MANAGED_TENANT_SETTING;
}
