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
 * The system tables that hold other users' statements, and with them other projects' key hashes.
 * A managed service lets a user with no grant read them; a self-run server refuses that itself.
 */
export const LWQL_MANAGED_HIDDEN_SYSTEM_TABLES = [
  "asynchronous_insert_log",
  "asynchronous_inserts",
  "errors",
  "processes",
  "query_cache",
  "query_log",
  "query_thread_log",
  "query_views_log",
  "text_log",
] as const;

/** Whether some server accepts the setting: the declared prefix, or the managed one's name. */
export function isAcceptedTenantSetting(name: string): boolean {
  return name.startsWith(LWQL_SELF_RUN_SETTING_PREFIX) || name === LWQL_MANAGED_TENANT_SETTING;
}
