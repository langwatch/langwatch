/**
 * ClickHouse schema migrations and storage maintenance, split from `@langwatch/clickhouse-client`
 * so querying processes do not carry the goose child process and SQL files. Imports the client,
 * never the reverse.
 */
export {
  ClickHouseMigrateTask,
  GooseClickHouseMigrationExecutor,
  migrateClickHouseEndpoint,
  resolveClickHouseMigrationTaskConfig,
} from "./clickhouse-migrate.task.ts";
export type {
  ClickHouseMigrationEndpoint,
  ClickHouseMigrationTaskConfig,
} from "./clickhouse-migrate.task.ts";

export {
  appliedMigrationVersions,
  DIMENSION_COMPAT_PROBE,
  dimensionCompatSettingFor,
  getMigrateStatus,
  getMigrateVersion,
  migrateDown,
  migrateReset,
  migrateUp,
  MigrationError,
  parseConnectionUrl,
  runMigrations,
} from "./goose.migration-runner.ts";
export type { ClickHouseConfig, GooseOptions } from "./goose.migration-runner.ts";

export { shippedMigrationsDigest } from "./migrations-digest.ts";

export {
  ClickHouseOrganizationCopy,
  OrganizationCopyRefusedError,
  OrganizationCopyShortfallError,
} from "./organization-copy.ts";
export type {
  CopySourceAccess,
  CopyWindow,
  OrganizationCopyReport,
  TableCopyReport,
  TableCopyVerdict,
} from "./organization-copy.ts";
export {
  COPY_SOURCE_ADDRESS_VARIABLE,
  OrganizationCopyConfigurationError,
  resolveOrganizationCopyEndpoints,
} from "./organization-copy.config.ts";
export type { OrganizationCopyEndpoints } from "./organization-copy.config.ts";
export { planOrganizationCopy } from "./organization-copy.plan.ts";
export type { CopyCatalogueTable, TableCopyPlan } from "./organization-copy.plan.ts";

export {
  buildDesiredTTLExpression,
  buildRetentionTTLExpression,
  hasLegacyRetentionTTL,
  hasRetentionTTL,
  parseTTLDaysFromEngineMetadata,
  reconcileTTL,
  resolveHotDays,
  shouldRewriteTTL,
  TABLE_TTL_CONFIG,
  TIERED_STORAGE_POLICY,
} from "./ttl.reconciler.ts";
export type { TableTTLEntry } from "./ttl.reconciler.ts";
