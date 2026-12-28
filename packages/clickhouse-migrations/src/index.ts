/**
 * ClickHouse schema migrations, storage maintenance and the app's access model (ADR-272), split
 * from `@langwatch/clickhouse-client` so querying processes carry neither the goose child process
 * and SQL files nor the identities' DDL. Imports the client, never the reverse.
 */
export {
  ClickHouseMigrateTask,
  GooseClickHouseMigrationExecutor,
  clickHouseSettingsFor,
  migrateClickHouseEndpoint,
  resolveClickHouseMigrationTaskConfig,
  resolveStagedClickHouseEndpoints,
} from "./clickhouse-migrate.task.ts";
export type {
  ClickHouseMigrationEndpoint,
  ClickHouseMigrationTaskConfig,
} from "./clickhouse-migrate.task.ts";
export {
  AdministratorMissingError,
  assertManagedServersAdministered,
  managedServersWithoutAdministrator,
  MANAGED_APP_WRITE_RIGHTS,
  managedAppWriteRoleOf,
  provisionManagedAppUser,
} from "./managed-server.app-user.ts";

export {
  appliedMigrationVersions,
  DIMENSION_COMPAT_PROBE,
  dimensionCompatSettingFor,
  getMigrateStatus,
  getMigrateVersion,
  isServerBusyError,
  migrateDown,
  migrateReset,
  migrateUp,
  MigrationError,
  parseConnectionUrl,
  runMigrations,
} from "./goose.migration-runner.ts";
export type { ClickHouseConfig, GooseOptions } from "./goose.migration-runner.ts";

export { shippedMigrationsDigest } from "./migrations-digest.ts";

export { BUSY_WAIT_MS, busyRetryingClient, retryWhileBusy } from "./busy-retry.ts";
export type { BusyWait } from "./busy-retry.ts";

export { CopyBeginning } from "./organization-copy.began.ts";
export { ClickHouseOrganizationCopy } from "./organization-copy.ts";
export { CopyDoesNotFitError } from "./organization-copy.fit.ts";
export { type MemoryGateServer, ServerMemoryGate } from "./organization-copy.memory.ts";
export {
  countedByRole,
  describeEstimate,
  MOVE_TIMING,
  OrganizationMove,
  OrganizationMoveStoppedError,
  OrganizationMoveUnfinishedError,
} from "./organization-move.ts";
export type {
  LeftBehind,
  MoveCopyRequest,
  MoveDirection,
  MoveEstimate,
  MoveLedger,
  MoveOutcome,
  MoveStep,
  MoveTiming,
  OrganizationMoveOptions,
} from "./organization-move.ts";
export { OrganizationMoveContents } from "./organization-move.contents.ts";
export { OrganizationMoveServer } from "./organization-move.server.ts";
export {
  alignShapes,
  assertSameShapes,
  MoveShapeError,
  sayShapesToAlign,
} from "./organization-move.shape.ts";
export {
  OrganizationCopyRefusedError,
  OrganizationCopyShortfallError,
} from "./organization-copy.errors.ts";
export { assertDistinctCopyServers, findManagedCopyTarget } from "./organization-copy.servers.ts";
export type {
  CopySourceAccess,
  CopyWindow,
  OrganizationCopyReport,
  TableCopyReport,
  TableCopyVerdict,
} from "./organization-copy.report.ts";
export {
  COPY_SOURCE_ADDRESS_VARIABLE,
  COPY_TARGET_ADDRESS_VARIABLE,
  OrganizationCopyConfigurationError,
  resolveOrganizationCopyBackEndpoints,
  resolveOrganizationCopyEndpoints,
  resolveOrganizationMoveEndpoints,
  resolvePlacementMoveEndpoints,
} from "./organization-copy.config.ts";
export type {
  OrganizationCopyBackEndpoints,
  OrganizationCopyEndpoints,
  OrganizationMoveEndpoints,
} from "./organization-copy.config.ts";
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

export {
  renderIdentitiesUsersD,
  renderIdentityDdl,
  yamlDocument,
} from "./access-model/access-identity.ts";
export type {
  AccessGrant,
  AccessIdentity,
  AccessProfileSetting,
  AccessRowPolicy,
  YamlValue,
} from "./access-model/access-identity.ts";

export {
  APP_READER_ENFORCING_NAMES,
  APP_READER_NAMES,
  APP_READER_SETTINGS_PREFIX,
  APP_READER_TENANT_TABLES,
  APP_WRITER_NAMES,
  APP_WRITER_TABLES,
  appReaderEnforcingIdentity,
  appReaderIdentity,
  appWriterIdentity,
  hiddenSystemTablePolicies,
  renderAppReaderDdl,
  renderAppReaderUsersD,
} from "./access-model/app-access-model.ts";
export type { AppAccessModelInput, AppWriterInput } from "./access-model/app-access-model.ts";
export {
  AliasFence,
  fenceLabelOf,
  type MoveFence,
  type MoveWay,
} from "./organization-move.fence.ts";
export { MoveRightsError, RoleFence } from "./organization-move.role-fence.ts";
