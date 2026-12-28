export type {
  DecideVendorLogInput,
  EmittedLevel,
  EmitVendorLogInput,
  VendorLogDecision,
  VendorLogLevel,
  VendorLogRecord,
  VendorLogger,
  VendorLogSink,
} from "./logging.ts";
export {
  decideVendorLog,
  emitVendorLog,
  vendorLoggerClassFor,
  VENDOR_CAUSE_FIELD,
} from "./logging.ts";
export type {
  AbortSignalLike,
  InsertRequest,
  QueryDriver,
  QueryKind,
  QueryRequest,
  QueryResult,
} from "./query.ts";
export type { ClickHouseQueryClientOptions, TenantSetRouting } from "./client.ts";
export {
  CLICKHOUSE_COLUMNS_QUERY,
  CLICKHOUSE_COLUMNS_REFRESH_MS,
  ClickHouseColumns,
} from "./present-columns.ts";
export { ClickHouseQueryClient, ClickHouseUnavailableErrorFactory } from "./client.ts";
export {
  ClickHouseConfigService,
  DuplicatePrivateClickHouseRouteError,
  InvalidClickHouseConfigurationError,
} from "./config.ts";
export type {
  ClickHouseConfiguration,
  ClickHouseConfigurationInput,
  ClickHouseMalformedRouteConfiguration,
  ClickHousePrivateRouteConfiguration,
  ClickHouseSharedConfiguration,
} from "./config.ts";
export {
  ClickHouseClientFactory,
  ClickHouseConnection,
  ClickHouseConnectionClosedError,
  ClickHouseConnectionService,
  ClickHouseNotConfiguredError,
  ClickHouseShutdownService,
} from "./connection.ts";
export type {
  ClickHouseClientCreationInput,
  ClickHouseCloseableClient,
  ClickHouseConnectionServiceOptions,
  ClickHouseInstance,
  MovingOrganizations,
} from "./connection.ts";
export {
  ClickHouseManagedClientService,
  ClickHouseManagedClientLogger,
  ClickHouseManagedClientTelemetry,
  ClickHouseOverloadErrorFactory,
  ClickHouseStatementAdmission,
  ClickHouseVendorClientFactory,
  createVendorClientResiliencePolicy,
  createResilientVendorClient,
  COUNT_SETTINGS,
  DEFAULT_CLICKHOUSE_SETTINGS,
  READ_BACK_FOLD_INSERT_SETTINGS,
  withClickHouseDefaultQuerySettings,
  withClickHouseStatementLimit,
  withClickHouseTenantScope,
  DEFAULT_CLICKHOUSE_IDLE_SOCKET_TTL_MS,
  DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_MS,
  DEFAULT_MIN_STATEMENT_QUEUE_DEPTH,
  DEFAULT_STATEMENT_QUEUE_DEPTH_PER_SLOT,
  DEFAULT_STATEMENT_LANE_RESERVE_SHARE,
  DEFAULT_STATEMENT_WAIT_TIMEOUT_MS,
  statementLaneCaps,
} from "./managed-client.ts";
export type {
  ClickHouseLaneStats,
  ClickHouseManagedClientOptions,
  ClickHouseStatementAdmissionOptions,
  ClickHouseStatementLane,
  ClickHouseStatementLimitOptions,
  ClickHouseStatementOperation,
  ClickHouseVendorClient,
  ClickHouseVendorClientOptions,
} from "./managed-client.ts";
export {
  coalesceKeyOf,
  DEFAULT_INSERT_COALESCE_MAX_ROWS,
  InsertCoalescer,
} from "./insert-coalescing.ts";
export type { CoalescedInsertRunner } from "./insert-coalescing.ts";
export { INSERT_FAILURE_MARK, isInsertFailure, markInsertFailure } from "./insertFailure.ts";
export type { RoutableStatementClient } from "./routingDriver.ts";
export { PrivateTargetSchemaError, routingDriver } from "./routingDriver.ts";
export type { PoolSizeSource, PoolSizingDecision, PoolSizingInput } from "./pool.ts";
export {
  ClickHouseWritesHeldError,
  OrganizationMoveUnknownError,
} from "./organizationMoveErrors.ts";
export type { RequestedMutation, TrackedMutation } from "./mutationStatement.ts";
export {
  ClickHouseMutationFailedError,
  ClickHouseMutationRunningError,
} from "./trackedMutations.ts";
export {
  isMoveFenceRefusal,
  isMoveNameOf,
  MOVE_NAME_PREFIX,
  moveNameOf,
} from "./organizationMoveFence.ts";
export type {
  OrganizationMovePhase,
  OrganizationMoveReport,
  OrganizationMoveState,
  StagedServer,
} from "./organizationMoves.ts";
export { OrganizationMoves } from "./organizationMoves.ts";
export { readBetweenMoves } from "./readBetweenMoves.ts";
export {
  DEFAULT_CLIENTS_PER_PROCESS,
  DEFAULT_SERVER_MAX_CONCURRENT_QUERIES,
  DEFAULT_SERVER_NODES,
  deriveFleetPoolCeiling,
  FALLBACK_POOL_SIZE,
  FLEET_SAFETY_FACTOR,
  MAX_POOL_SIZE,
  MIN_POOL_SIZE,
  poolSizingFromEnv,
  resolvePoolSize,
} from "./pool.ts";
export type { BackoffInput, TransientClassificationInput } from "./resilience.ts";
export {
  isTransientClickHouseError,
  jitteredBackoffMs,
  QUERY_CAUSE_FIELD,
  RETRY_CAUSE_FIELD,
  retryNoticeLevel,
  TRANSIENT_HTTP_STATUSES,
  TRANSIENT_NETWORK_CODES,
} from "./resilience.ts";
export type {
  RetryAttemptNotice,
  RetryNotice,
  RetryOptions,
  RunWithRetryOptions,
} from "./retry.ts";
export { RetryPolicy, runWithRetry } from "./retry.ts";
export type {
  ClickHouseServingServer,
  PrivateClickHouseServer,
  PrivateRouteProblem,
  PrivateRouteRefusal,
  PrivateRouteVariable,
  RecordedPrivateDataplane,
  RoutingTable,
  TenantDirectory,
  TenantRoute,
  ClickHouseTenantPlacement,
  TenantPlacement,
  TenantRouter,
  TenantRouterOptions,
} from "./tenancy.ts";
export {
  createTenantRouter,
  DuplicateRouteError,
  PLATFORM_TENANT,
  isPlacementId,
  isServedBy,
  PLACEMENT_ID_PREFIX,
  placementIdsOf,
  privateServersOf,
  PRIVATE_ROUTE_ENV_PREFIX,
  parseRetiredRoutingTable,
  parseRoutingTable,
  parseStagedRoutingTable,
  PrivateRouteRefusalFactory,
  PrivateRouteUnavailableError,
  privateRouteNameOf,
  privateRouteVariableOf,
  RETIRED_ROUTE_ENV_PREFIX,
  STAGED_ROUTE_ENV_PREFIX,
  UnknownTenantError,
} from "./tenancy.ts";
export type {
  SkippedTenantCheck,
  TenantGuardOptions,
  TenantScopeViolation,
} from "./tenantGuard.ts";
export {
  StatementReporter,
  type StatementLogSink,
  type StatementMetrics,
  type StatementOutcome,
} from "./statementReporting.ts";
export type { VendorQueryType } from "./statementShape.ts";
export type { VendorClientResilienceOptions, VendorStatementClient } from "./vendorClient.ts";
export {
  VendorClientPolicy,
  VendorClientResilience,
  VendorClientResiliencePolicy,
} from "./vendorClient.ts";
export {
  checkInsertTenantScope,
  checkStatementTenantScope,
  checkTenantScope,
  describeTenantScopeViolation,
  tableNamedBy,
  TenantGuard,
  TenantScopeError,
} from "./tenantGuard.ts";
export type {
  QueryErrorDescriptor,
  QueryOutcome,
  Span,
  StatementPlace,
  TracedWrite,
  TraceOptions,
  Tracer,
} from "./tracing.ts";
export { describeQueryError, QueryTracer, SPAN_ATTRIBUTES } from "./tracing.ts";
export type {
  RetentionDaysProvider,
  RetentionFloorLogger,
  RetentionFloorQuery,
  RetentionFloorServiceOptions,
} from "./retentionFloor.ts";
export {
  DEFAULT_RETENTION_CACHE_MAX_ENTRIES,
  DEFAULT_RETENTION_CACHE_TTL_MS,
  DEFAULT_RETENTION_FLOOR_MARGIN_MS,
  RetentionFloorService,
} from "./retentionFloor.ts";

/** The ClickHouse schema migration task — goose runner, TTL reconciliation,
 * and the `@langwatch/task` catalogue entry that runs both. */
export {
  ClickHouseSchemaLock,
  DEFAULT_CLICKHOUSE_SCHEMA_LOCK_PATH,
  type ClickHouseSchemaLockOptions,
} from "./schema-lock.ts";

export {
  administeredRouteOf,
  ADMIN_ROUTE_ENV_PREFIX,
  AdminRouteUnusableError,
  type AdministeredRoute,
} from "./adminUrl.ts";
export {
  MANAGED_SERVER_CLUSTER,
  MANAGED_SERVER_QUERY_SETTINGS,
  parseServerKinds,
  SERVER_KIND_ENV_PREFIX,
  ServerKindUnreadableError,
  serverKindOf,
  serverKindsWithoutRoute,
} from "./serverKind.ts";
export type { ClickHouseServerKind, ServerKinds } from "./serverKind.ts";
export {
  MANAGED_SERVER_STARTING_STATEMENTS,
  managedStatementShare,
  QUERY_LIMIT_QUERY,
  type ManagedStatementShare,
  type StatementLimits,
  statementLimitsOf,
  SERVER_QUERY_LIMIT_QUERY,
} from "./queryLimit.ts";
export {
  FINAL_PRUNING_QUERY,
  FINAL_PRUNING_SETTING,
  FINAL_PRUNING_SETTINGS,
  opensEveryPartition,
} from "./finalPruning.ts";
export { THREAD_CAP_QUERY, threadCapOf } from "./threadCap.ts";

/** Every time-partitioned table's prunable columns — the one map the cold-scan
 * detector and the analytics-server JOIN bound guard both read, so they can't
 * drift apart. */
export { detectColdScan } from "./coldScanDetector.ts";
export { TIME_PARTITIONED_TABLES } from "./timePartitionedTables.ts";

/** The partition-window read policy (ADR-068): one hinted attempt, a graceful
 * widening, and exactly one counted outcome. Shared so trace and scenario reads
 * prune and report identically instead of each carrying their own copy. */
export {
  DEFAULT_PARTITION_WINDOW_MS,
  RESOLVER_RECENT_WINDOW_MS,
  queryWindowed,
  setWindowedReadMetrics,
} from "./windowedRead.ts";
export type {
  QueryWindowedOptions,
  WindowFallback,
  WindowFragment,
  WindowedReadMetrics,
  WindowedReadOutcome,
} from "./windowedRead.ts";

/** Id indexes (dev/docs/plans/id-index-2026-10-10.md): the readiness seam, the bounded lookup by
 * id, and the background fill each owner's step drives. */
export type {
  IdIndexBounds,
  IdIndexFlags,
  IdIndexKey,
  IdIndexLookup,
  IdIndexReader,
  IdIndexTimeFormat,
} from "./idIndexFlags.ts";
export type { IdIndexDeclaration } from "./idIndexFlags.ts";
export { defineIdIndex, idIndexName, SHARED_CLICKHOUSE_TARGET } from "./idIndexFlags.ts";
export type { IdIndexMarkerStatements, IdIndexMarkerTable } from "./idIndexReadiness.ts";
export {
  hasIdIndexMarker,
  ID_INDEX_FILL_MARKER,
  ID_INDEX_READINESS_RECHECK_MS,
  IdIndexReadiness,
  idIndexReadinessTargets,
  idIndexTargetRoute,
  isIdIndexReadinessStatement,
  writeIdIndexMarker,
} from "./idIndexReadiness.ts";
export type { IdIndexMissLogger, IndexedReadOptions } from "./indexedRead.ts";
export {
  ID_INDEX_MISS_PROBE,
  ID_INDEX_WIDEN_MS,
  idIndexMissWindow,
  indexedRead,
  indexWindow,
  reportIndexMissFound,
  setIdIndexMissLogger,
} from "./indexedRead.ts";
export type { IdIndexRetentionBatch } from "./idIndexRetention.ts";
export {
  ID_INDEX_KEPT_FOREVER_DAYS,
  ID_INDEX_RAISE_PARAM_BYTES,
  ID_INDEX_RETENTION_RAISE,
  idIndexRetentionDays,
  idIndexRetentionRaises,
  idIndexTenantsStatement,
} from "./idIndexRetention.ts";
export type {
  FillIdIndexesOptions,
  IdIndexFillCheckpoint,
  IdIndexFillCursor,
  IdIndexFillReport,
  IdIndexFillClient,
  IdIndexFillTarget,
  IdIndexOwnerFill,
  IdIndexRetentionRaise,
  IdIndexStatements,
} from "./idIndexFill.ts";
export type { IdIndexKeyRange, IdIndexTenantSplit } from "./idIndexFill.ts";
export {
  DEFAULT_ID_INDEX_BATCH_ROWS,
  fillIdIndexes,
  fillOwnerIdIndexes,
  fillReportOf,
  fillStatement,
  IdIndexFillIncompleteError,
  idIndexFillTargets,
  isBatchTooLarge,
  sortKeyLeadsWith,
} from "./idIndexFill.ts";
export type { ClickHouseClientResolver, ReadResource } from "./authorized-reads.ts";
export type { StatementScopeViolation } from "./statementScopeError.ts";
export { ID_BOUND_PARAM_PREFIX, StatementScopeError } from "./statementScopeError.ts";
export type {
  IdBound,
  IdBoundOptions,
  IdBoundResolved,
  IdIndexRegistryStatements,
} from "./idBound.ts";
export { hasIdBound, ID_BOUND_MARKER, idBoundOf, IdIndexRegistry, readIdBound } from "./idBound.ts";
export type {
  HeldTraceBound,
  TenantScopeTimeColumn,
  TraceBearingTimeColumn,
} from "@langwatch/clickhouse-markers";
export {
  keepingArchivedTraces,
  tenantScope,
  tenantScopeForLatestVersion,
  tenantScopeKeepingArchivedTraces,
  tenantScopeWithConditions,
  tenantSet,
  lastTraceRemoval,
  removedTraceKeys,
  TRACE_REMOVAL_READ_COLUMNS,
  TRACE_REMOVALS_TABLE,
  withoutLogsOfRemovedTraces,
  withoutRemovedTraces,
} from "@langwatch/clickhouse-markers";
export { refuseOverBudget, STATEMENT_BYTE_BUDGET } from "./statementBudget.ts";
export {
  AuthorizedClickHouse,
  braidConditionExpression,
  conditionsExpression,
  expandFragment,
  expandStatement,
  fenceExpression,
  fenceFor,
  HAND_WRITTEN_TENANT_PREDICATE,
  ownProjectIdOf,
  singleTenantOf,
  TenantReaderClientUnavailableError,
  TenantScopedReader,
  tenantScopeKey,
} from "./authorized-reads.ts";
export {
  identityOf,
  SystemIdentityAbsentError,
  SystemIdentityAbsentErrorFactory,
  type ClickHouseIdentity,
  type IdentityOperation,
} from "./identity/statementIdentity.ts";
export {
  ShadowSampler,
  type ShadowDivergence,
  type ShadowSamplerOptions,
} from "./identity/shadowSampler.ts";
export {
  TENANT_IDS_SETTING,
  TENANT_SETTING_PREFIX,
  TenantSettingError,
  type TenantSettingViolation,
} from "./identity/tenantSetting.ts";
