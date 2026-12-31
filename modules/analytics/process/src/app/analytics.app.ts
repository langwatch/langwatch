import {
  AggregateUnattendedReadError,
  analyticsServerConfig,
  type AnalyticsServerConfig,
  AnalyticsApi as AnalyticsApiToken,
  MAX_LWQL_LENGTH,
  type AnalyticsFeedbacksPageParams,
  type AnalyticsFeedbacksPageResult,
  type AnalyticsFeedbacksResult,
  type AnalyticsFilterOption,
  type AnalyticsMetricSource,
  type AnalyticsReadInput,
  type CostReadOptions,
  type AnalyticsTimeseriesInput,
  type AnalyticsTimeseriesReadOptions,
  type AnalyticsTimeseriesResult,
  type AnalyticsTopDocumentsResult,
  type LangWatchQLAvailability,
  type LangWatchQLCaller,
  type LangWatchQLExecuteInput,
  type LangWatchQLPassInput,
  type LangWatchQLRateBudget,
  type LangWatchQLKeyDoor,
  type LangWatchQLKeyReach,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
  type LangWatchQLRunTelemetry,
  LangWatchQLProjectNotFoundError,
  type LangWatchQLRunCaller,
  type LangWatchQLAcceptedStatement,
  type LangWatchQLAppFunctionCall,
  type LangWatchQLJudgementCall,
  type LangWatchQLSchema,
  type LangWatchQLSpanDataFloor,
  type LangWatchQLManagedPromptVersionFloor,
  type LangWatchQLKeyStatementRequest,
  type LangWatchQLTextHydrationInput,
  type LangWatchQLTextPage,
  type LangWatchQLStatementDescription,
  type LangWatchQLStatementSaver,
  type LangWatchQLValidationInput,
  type QueryReference,
  type AnalyticsApi as AnalyticsApiContract,
  type AnalyticsEvaluationReadInput,
  type AnalyticsEvaluationRollupAppendBatchInput,
  type AnalyticsEvaluationRollupAppendInput,
  type AnalyticsEvaluationRow,
  type LangWatchQLTimeWindow,
  type LangWatchQLValidationResult,
  type LangWatchQLReadableProject,
  type AnalyticsEvaluationUpsertInput,
} from "@langwatch/analytics-contract";
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { type Authorization, type RestCredentialPrincipal } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { ConfigParseError } from "@langwatch/config";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
/**
 * The analytics feature's application: what both doors call, holding every service and
 * port as the one typed thing a transport is given. A caller is always an argument,
 * never read from a session, so one operation serves a browser, an API key, or a background job.
 */
import type { EventingCommands } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ValidationError } from "@langwatch/handled-error";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { InProcessTenantStatementLimiter } from "@langwatch/limiter";
import { createLogger } from "@langwatch/observability";
import type { FeatureSetup } from "@langwatch/process";
import {
  OverloadedRefusal,
  parseServerKinds,
  privateRouteNameOf,
  serverKindOf,
  StatementBoundTelemetry,
  storesOwner,
} from "@langwatch/process-stores";
import { isAggregateProjectKind, ProjectApi } from "@langwatch/project-contract";
import {
  apiKeyPepper,
  credentialsSecret,
  intoKeyPepper,
  Secret,
  sessionSecret,
  type ScopedSecrets,
} from "@langwatch/secrets";
import { toEpochMs, type Instant } from "@langwatch/time";
import {
  filtersReadSpanType,
  type SpanAnalyticsFloor,
  TraceApi,
  type ThreadTraceIds,
  type Trace,
  type FilterAttributeRead,
  TRACE_FILTER_EXAMPLES,
} from "@langwatch/trace-contract";

import type { AnalyticsChannels } from "../channels/analytics.channels.ts";
import type { AnalyticsTraceErasurePipeline } from "../eventing/analytics-trace-erasure.pipeline.ts";
import {
  type AnalyticsTraceRemovalHoldsPipeline,
  buildAnalyticsTraceRemovalHoldsPipeline,
} from "../eventing/analytics-trace-removal-holds.pipeline.ts";
import { lwqlHydrationKeyCap } from "../features/app-functions/rules/langwatch-ql-app-function-catalog.rules.ts";
import { canProvisionAppFunctions } from "../features/app-functions/rules/langwatch-ql-app-function-store.rules.ts";
import { statementMightCallEvalFunction } from "../features/app-functions/rules/langwatch-ql-eval-function-catalog.rules.ts";
import { LangWatchQLHydrationComputeService } from "../features/hydration/services/langwatch-ql-hydration-compute.service.ts";
import {
  LangWatchQLHydrationReadService,
  type LangWatchQLThreadTraceIdsReadInput,
  type LangWatchQLThreadTraceReadInput,
  type LangWatchQLTraceReadInput,
  type LangWatchQLTraceSource,
} from "../features/hydration/services/langwatch-ql-hydration-read.service.ts";
import { LangWatchQLHydrationService } from "../features/hydration/services/langwatch-ql-hydration.service.ts";
import { LangWatchQLFinalReadProfileService } from "../features/provisioning/services/langwatch-ql-final-read-profile.service.ts";
import { LangWatchQLProductionProvisioningService } from "../features/provisioning/services/langwatch-ql-production-provisioning.service.ts";
import type { LwqlAppOwnedDrift } from "../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import type { AnalyticsAttributeKeysRepository } from "../features/unseen-attributes/repositories/analytics-attribute-keys.repository.ts";
import { LangWatchQLUnseenAttributesService } from "../features/unseen-attributes/services/langwatch-ql-unseen-attributes.service.ts";
import type { AnalyticsRecencyRepository } from "../repositories/analytics-recency.repository.ts";
import type {
  AnalyticsRepositories,
  LangWatchQlSupply,
} from "../repositories/analytics.repositories.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LwqlKeyMapClickHouseRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-key-map.repository.ts";
import { LwqlLocalKeyMapClickHouseRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-local-key-map.repository.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import { RoutedLangWatchQLExecutorRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import type { LangWatchQLAccessModelAnswer } from "../repositories/langwatch-ql-access-model-answer.repository.ts";
import type { LangWatchQLAppFunctionStoreRepository } from "../repositories/langwatch-ql-app-function-store.repository.ts";
import type {
  LangWatchQLConnection,
  LangWatchQLRouter,
} from "../repositories/langwatch-ql-executor.repository.ts";
import type { LwqlKeyMapConflictRepository } from "../repositories/langwatch-ql-key-map-conflict.repository.ts";
import type { ClickHouseAdminStatements } from "../repositories/langwatch-ql-provisioning.repository.ts";
import {
  filterFieldRequiresKey,
  filterFieldRequiresSubkey,
} from "../rules/analytics-filter-catalogue.rules.ts";
import { readLegacyTimeseriesBody } from "../rules/analytics-legacy-body.rules.ts";
import { savedWorkbenchChartPlatformUrl as savedWorkbenchChartPlatformUrl_ } from "../rules/analytics-platform-url.rules.ts";
import {
  canReadDocuments,
  chartAttributeReads,
  findRestrictedFields,
  refuseRestrictedFields,
  visibleFeedbackEvent,
  withFixedOrigins,
} from "../rules/chart-attributes.rules.ts";
import {
  isPickerHidden,
  readsAttributes,
  visibleOptions,
} from "../rules/filter-option-attributes.rules.ts";
import type { LwqlAccessModelOwner } from "../rules/langwatch-ql-config-store.rules.ts";
import { langWatchQLJudgementCalls } from "../rules/langwatch-ql-judgement-questions.rules.ts";
import {
  keyMaySpend,
  keyReachProjectIds,
  keyRunTelemetry,
} from "../rules/langwatch-ql-key-caller.rules.ts";
import { DEFAULT_LWQL_RESULT_LIMITS } from "../rules/langwatch-ql-result-limits.rules.ts";
import {
  langWatchQLQueryHashKey,
  langWatchQLRunProjectIds,
} from "../rules/langwatch-ql-run-telemetry.rules.ts";
import { dashboardsEnabled, lwqlEnabled } from "../rules/lwql-access.rules.ts";
import {
  derivedRestrictedUser,
  LWQL_PRIVATE_READER_PASSWORD_ENV_PREFIX,
  type LwqlCredentials,
  resolveLwqlCredentials,
} from "../rules/lwql-default-credentials.rules.ts";
import {
  keyMapModeOf,
  LWQL_PRIVATE_KEY_MAP_ENV_PREFIX,
  type LwqlPrivateKeyMapModes,
  parsePrivateKeyMapModes,
  pushedOrganizationIds,
} from "../rules/lwql-private-key-map-mode.rules.ts";
import {
  type LwqlPrivateReaderOf,
  parsePrivateReaderPasswords,
  privateReaderLookupOf,
} from "../rules/lwql-private-reader.rules.ts";
import { traceProtectionsOf } from "../rules/lwql-trace-protections.rules.ts";
import { buildQueryReference } from "../rules/query-reference.rules.ts";
import { AnalyticsTraceErasureService } from "../services/analytics-trace-erasure.service.ts";
import { LoggingAnalyticsTripwireService } from "../services/analytics-tripwire.service.ts";
import { AnalyticsService as AnalyticsServiceClass } from "../services/analytics.service.ts";
import { DashboardWidgetAccessService } from "../services/dashboard-widget-access.service.ts";
import { FilterService } from "../services/filter.service.ts";
import { LangWatchQLAggregateScopeService } from "../services/langwatch-ql-aggregate-scope.service.ts";
import { LangWatchQLBoundsService } from "../services/langwatch-ql-bounds.service.ts";
import {
  LangWatchQLConnectionService,
  LWQL_CONNECTION_DEFAULTS,
} from "../services/langwatch-ql-connection.service.ts";
import { LwqlRoutedPushTargetsService } from "../services/langwatch-ql-key-map-push-targets.service.ts";
import {
  type LwqlKeyMapPushOutcome,
  LwqlKeyMapPushService,
} from "../services/langwatch-ql-key-map-push.service.ts";
import { LwqlKeyMapService } from "../services/langwatch-ql-key-map.service.ts";
import { LwqlLocalKeyMapService } from "../services/langwatch-ql-local-key-map.service.ts";
import {
  type LangWatchQLPlacementTarget,
  LangWatchQLPlacementGateService,
} from "../services/langwatch-ql-placement-gate.service.ts";
import {
  LangWatchQLPrivateAccessModelProbeService,
  type PrivateProbeDeps,
} from "../services/langwatch-ql-private-access-model-probe.service.ts";
import {
  LangWatchQLQueryScopeService,
  type LangWatchQLQueryScope,
} from "../services/langwatch-ql-query-scope.service.ts";
import { LangWatchQLReadableProjectsService } from "../services/langwatch-ql-readable-projects.service.ts";
import { LangWatchQLReleaseFlagsService } from "../services/langwatch-ql-release-flags.service.ts";
import type { LangWatchQLRunPlacement } from "../services/langwatch-ql-route.service.ts";
import { LangWatchQLRunScopeService } from "../services/langwatch-ql-run-scope.service.ts";
import { LangWatchQLRunTelemetryService } from "../services/langwatch-ql-run-telemetry.service.ts";
import { LangWatchQLStatementDescriptionService } from "../services/langwatch-ql-statement-description.service.ts";
import { LangWatchQLValidationReportService } from "../services/langwatch-ql-validation-report.service.ts";
import {
  DEFAULT_LWQL_DATABASE,
  LangWatchQLService as LangWatchQLServiceClass,
} from "../services/langwatch-ql.service.ts";
import { SpanAnalyticsFloorReadService } from "../services/span-analytics-floor-read.service.ts";
import { WorkbenchProtectionsService } from "../services/workbench-protections.service.ts";
import {
  convergeLwqlAccessModel,
  fillLwqlProjectKeys,
  findLwqlAppOwnedDrift,
  type LwqlConvergencePlan,
  type LwqlProjectKeyFillReport,
} from "../tasks/lwql-provision.task.ts";
import type {
  AnalyticsLegacyApi,
  AnalyticsLegacyTimeseriesAnswer,
} from "../transport/analytics-legacy.rest.ts";
import type { AnalyticsQueryApi } from "../transport/query.rest.ts";

/** ADR-034: runs the legacy read beside the routed one and logs a divergence. */
const ANALYTICS_READ_TRIPWIRE_FLAG = "release_event_sourced_analytics_read_tripwire";

/** Waiting analytics reads per tenant; only a tenant flooding the process is refused. */
const TENANT_ANALYTICS_MAX_QUEUED = 64;

/** Under the 100s proxy cut: 45s here, 20s for a process slot, 30s on the wire. */
const TENANT_ANALYTICS_WAIT_TIMEOUT_MS = 45_000;

/** The label the tenant gate's gauges, wait histogram and shed counter carry. */
const TENANT_ANALYTICS_METRICS_INSTANCE = "tenant-analytics";

/**
 * The filter-value read this feature makes on the host's filter registry — declared
 * as the one method it calls, since which fields exist and what a stored filter means
 * is the host's catalogue, not Analytics' own.
 */
type AnalyticsFilterOptionsLookup = Readonly<{
  getFilterOptions(
    input: Readonly<{
      projectId: string;
      field: string;
      query?: string;
      key?: string;
      subkey?: string;
      startDate: number;
      endDate: number;
      scope?: { conditions: string[]; params: Record<string, unknown> };
      authorization: Authorization;
      /** Where span_analytics is complete, for a span-type picker or scope. */
      spanAnalyticsFloor?: SpanAnalyticsFloor;
    }>,
  ): Promise<AnalyticsFilterOption[]>;
}>;

/** What one filter picker is asking for, before the narrowing rule is applied. */
type AnalyticsFilterOptionsRequest = Readonly<{
  projectId: string;
  field: string;
  startDate: number;
  endDate: number;
  query?: string | undefined;
  key?: string | undefined;
  subkey?: string | undefined;
  /** Every filter currently applied, including the one being selected. */
  filters?: Record<string, unknown> | undefined;
}>;

/** What the process composes this feature's application from. */
interface AnalyticsAppDependencies {
  /** Analytics' part of a GDPR erasure (ADR-217): its own pipeline and subscriber. */
  traceErasure?: AnalyticsTraceErasureService;
  analytics: AnalyticsServiceClass;
  /** The host's filter catalogue; see {@link AnalyticsFilterOptionsLookup}. */
  filterOptions: AnalyticsFilterOptionsLookup;
  /** The service this app builds: its runs also say which ClickHouse their route chose. */
  langWatchQL: LangWatchQLServiceClass;
  /**
   * Counts every LangWatchQL run: the answered ones inside `langWatchQL`, the refused ones at
   * this app's doors. One instance, so both halves write the same series.
   */
  runTelemetry: LangWatchQLRunTelemetryService;
  /** One hydration stage, shared by the synchronous query and a run's text pages. */
  hydration: LangWatchQLHydrationService;
  /** The Workbench's rollout gate and its two independent protection sources. */
  featureFlags: FeatureFlagApi;
  authz: AuthzApi;
  dataPrivacy: DataPrivacyApi;
  /** The SAME project peer the rollout gate and the run-caller's identity read. */
  projects: ProjectApi;
  /** Instant Evals' answer to whether a project may call an eval function (ADR-182). */
  instantEvals: Pick<InstantEvalApi, "isEnabled">;
  /** The per-project window every LangWatchQL execution is counted against. */
  lwqlBounds: LangWatchQLBoundsService;
  /** The peer every app-function value is read and rendered through. */
  traces: TraceApi;
  /** Where the server would keep the app functions, for the checkup's provisioning probe. */
  appFunctionStore: LangWatchQLAppFunctionStoreRepository;
  /** The newest slim-table row per source, which the graph-alert heartbeat reads. */
  recency: AnalyticsRecencyRepository;
  attributeKeys: AnalyticsAttributeKeysRepository;
  /** The access model's owner probe and convergence; no-ops where LangWatchQL is unavailable. */
  lwqlProvisioning: LwqlProvisioningOperations;
  /** The gate every LangWatchQL run passes; the worker stores the access model answer with it. */
  lwqlPlacement: LangWatchQLPlacementGateService;
  /** A new project's key-map row, written on project's created event; no-op without LangWatchQL. */
  lwqlKeyMap: LwqlKeyMapService;
  /** Pushes a pushed-mode organisation's key map to its own ClickHouse (ADR-200). */
  lwqlKeyMapPush: LwqlKeyMapPushService;
  /** The markers a push writes where a server holds another organisation's project. */
  lwqlKeyMapConflicts: LwqlKeyMapConflictRepository;
  lwqlPushedOrganizationIds: readonly string[];
  /** How many members one group project's statement may name; the key set's ceiling unset. */
  lwqlAggregateMaxMembers?: number;
}

/** The peer modules the Workbench's access rules read, resolved through their own tokens. */
type AnalyticsDependencies = Readonly<{
  featureFlags: typeof FeatureFlagApi;
  authz: typeof AuthzApi;
  dataPrivacy: typeof DataPrivacyApi;
  projects: typeof ProjectApi;
  /** The plan the LangWatchQL execution window resolves through. */
  plans: typeof EntitlementApi;
  /** Every app-function value is one of this peer's traces, rendered by it. */
  traces: typeof TraceApi;
  /** The owner of the platform retention default an evaluation row is stamped with. */
  retention: typeof DataRetentionApi;
}>;

type LwqlProvisioningOperations = Readonly<{
  probeOwner: () => Promise<LwqlAccessModelOwner>;
  keepReaderProfile: () => Promise<void>;
  converge: () => Promise<void>;
  findAppOwnedDrift: () => Promise<LwqlAppOwnedDrift>;
  convergeAppOwned: (drift: LwqlAppOwnedDrift) => Promise<void>;
  fillProjectKeys: (input: { dryRun: boolean }) => Promise<LwqlProjectKeyFillReport>;
}>;

/** Where a run leaves the projects its scope resolved to and the ClickHouse its route chose. */
interface ResolvedRun extends LangWatchQLRunPlacement {
  projectIds: readonly string[] | undefined;
}

const NO_DRIFT: LwqlAppOwnedDrift = { clickHouse: [], postgres: [], isKeyMapMissing: false };

const lwqlLogger = createLogger("langwatch:analytics:lwql:provisioning");

/** Bounds each request that writes key rows, so one unresponsive server cannot hold the process. */
const KEY_ROWS_REQUEST_TIMEOUT_MS = 15_000;

const LWQL_UNAVAILABLE: LwqlProvisioningOperations = {
  probeOwner: () => Promise.resolve("none"),
  keepReaderProfile: () => Promise.resolve(),
  converge: () => Promise.resolve(),
  findAppOwnedDrift: () => Promise.resolve(NO_DRIFT),
  convergeAppOwned: () => Promise.resolve(),
  fillProjectKeys: () => Promise.resolve({ inserted: 0, blankKeys: 0 }),
};

/** The admin seam with statements to send: what provisioning and the key map write through. */
type LangWatchQlAdminWithStatements = Extract<
  LangWatchQlSupply["admin"],
  { statements: ClickHouseAdminStatements }
>;

/** The gate's provisioning read: who owns the access model on the admin target (ADR-200). */
function lwqlAccessModelProbe({
  admin,
  connection,
}: {
  admin: LangWatchQlSupply["admin"];
  connection: LangWatchQLConnection | null;
}): { configured: boolean; probeOwner: (() => Promise<LwqlAccessModelOwner>) | null } {
  if (!admin.configured || !connection) {
    return { configured: false, probeOwner: () => Promise.resolve("none") };
  }
  // A reader-only process holds no system credential: the worker's stored answer decides.
  if (admin.statements === null) return { configured: true, probeOwner: null };
  const names = LangWatchQLProductionProvisioningService.create().names({ connection });
  const repository = ClickHouseLangWatchQLProvisioningRepository.create({
    statements: admin.statements,
  });
  return { configured: true, probeOwner: () => repository.probeOwner({ names }) };
}

/** The private servers' provisioning read: the organisation's derived reader, never an admin. */
function lwqlPrivateAccessModelProbe({
  router,
  ...deps
}: { router: LangWatchQLRouter | null } & Omit<PrivateProbeDeps, "router">): {
  probe(input: {
    projectIds: readonly string[];
    organizationId: string;
  }): Promise<LangWatchQLAccessModelAnswer>;
} {
  if (!router) return { probe: () => Promise.resolve("not_provisioned") };
  return LangWatchQLPrivateAccessModelProbeService.create({ router, ...deps });
}

/** The server LangWatchQL queries, by origin, for the placement gate to compare (ADR-200). */
function lwqlTargetOf({
  connection,
}: {
  connection: LangWatchQLConnection | null;
}): LangWatchQLPlacementTarget {
  return connection
    ? { configured: true, origin: new URL(connection.url).origin }
    : { configured: false };
}

/** The reconvergence watch's operations and the key-map fill, over the admin seam (ADR-159). */
function lwqlProvisioningOperations({
  admin,
  postgres,
  database,
  connection,
  readerPassword,
  isDerived,
  settings,
  projectKeys,
}: {
  admin: LangWatchQlAdminWithStatements;
  postgres: Extract<LangWatchQlSupply["postgres"], { configured: true }>;
  database: LangWatchQlSupply["database"];
  connection: LangWatchQLConnection;
  readerPassword: string | undefined;
  /** The passwords came from the key pepper: a provisioning failure warns instead of failing. */
  isDerived: boolean;
  settings: AnalyticsServerConfig["langwatchQl"];
  projectKeys: ProjectApi;
}): LwqlProvisioningOperations {
  const names = LangWatchQLProductionProvisioningService.create().names({ connection });
  const openRepository = () =>
    ClickHouseLangWatchQLProvisioningRepository.create({ statements: admin.statements });
  const plan = (postgresReaderPassword: string): LwqlConvergencePlan => ({
    request: {
      requested: true,
      complete: true,
      connection,
      postgresReaderPassword,
      endpoint: {
        host: settings.postgresHost || postgres.host,
        port: postgres.port,
        database: postgres.database,
      },
    },
    names,
    sourceDatabase: () => admin.target.database,
    schema: postgres.schema,
    ...(postgres.connectionLimit === undefined
      ? {}
      : { connectionLimit: postgres.connectionLimit }),
    settings: {
      LWQL_ACCESS_MODEL_MODE: settings.accessModelMode,
      LWQL_ACCESS_MODEL_SQL_SINGLE_NODE: settings.sqlSingleNode,
      CLICKHOUSE_CLUSTER: settings.clickhouseCluster,
    },
    openRepository,
  });
  const finalReadProfile = LangWatchQLFinalReadProfileService.create();
  const operations: LwqlProvisioningOperations = {
    probeOwner: () => openRepository().probeOwner({ names }),
    keepReaderProfile: async () => {
      if (settings.accessModelMode !== "sql") return;
      await finalReadProfile.keep({ repository: openRepository(), names });
    },
    converge: async () => {
      // SQL mode only: in rendered mode a config store owns the access entities.
      if (settings.accessModelMode !== "sql" || readerPassword === undefined) return;
      await convergeLwqlAccessModel({
        database: database(),
        plan: plan(readerPassword),
        isDerived,
      });
    },
    // Rendered mode only: SQL mode keeps its owner-probe re-provision, unchanged.
    findAppOwnedDrift: async () => {
      if (settings.accessModelMode === "sql" || readerPassword === undefined) return NO_DRIFT;
      return findLwqlAppOwnedDrift({ database: database(), plan: plan(readerPassword) });
    },
    convergeAppOwned: async (drift) => {
      if (settings.accessModelMode === "sql" || readerPassword === undefined) return;
      await convergeLwqlAccessModel({
        database: database(),
        plan: plan(readerPassword),
        failOnError: true,
        isDerived,
        only: drift,
      });
    },
    fillProjectKeys: ({ dryRun }) =>
      fillLwqlProjectKeys({
        openRepository,
        projectKeys,
        names,
        sourceDatabase: admin.target.database,
        dryRun,
      }),
  };
  return readerPassword === undefined ? warningCheckOff(operations) : operations;
}

/** Without the reader password the check is off; said once, where a check runs, not on the api. */
function warningCheckOff(operations: LwqlProvisioningOperations): LwqlProvisioningOperations {
  let warned = false;
  const warn = (): void => {
    if (warned) return;
    warned = true;
    lwqlLogger.warn(
      "LWQL_POSTGRES_READER_PASSWORD is not set, so the LangWatchQL reconvergence check is off on this worker",
    );
  };
  return {
    ...operations,
    converge: () => {
      warn();
      return operations.converge();
    },
    findAppOwnedDrift: () => {
      warn();
      return operations.findAppOwnedDrift();
    },
  };
}

type AnalyticsSetup = FeatureSetup<
  AnalyticsDependencies,
  AnalyticsServerConfig,
  AnalyticsRepositories,
  AnalyticsChannels
>;

/**
 * LangWatchQL's passwords and access model mode: the explicit secrets, or, where none is set,
 * derived from the key pepper (analytics-lwql-default-credentials.feature).
 */
function lwqlCredentials({
  secrets,
  settings,
}: {
  secrets: ScopedSecrets;
  settings: AnalyticsServerConfig["langwatchQl"];
}): Promise<LwqlCredentials> {
  return secrets.into(AnalyticsModule.secrets.lwqlClickHousePassword, (clickHousePassword) =>
    secrets.into(AnalyticsModule.secrets.lwqlPostgresReaderPassword, (postgresReaderPassword) =>
      intoKeyPepper(secrets, (keyPepper) =>
        resolveLwqlCredentials({
          clickHousePassword:
            typeof clickHousePassword === "string" ? clickHousePassword : undefined,
          postgresReaderPassword:
            typeof postgresReaderPassword === "string" ? postgresReaderPassword : undefined,
          accessModelMode: settings.accessModelMode,
          installMethod: settings.installMethod,
          keyPepper,
        }),
      ),
    ),
  );
}

/**
 * The deployment secret the query-hash key derives from, first set wins: API_KEY_PEPPER,
 * CREDENTIALS_SECRET, NEXTAUTH_SECRET, as api-key peppers keys. None refuses the boot rather
 * than logging a hash anyone can recompute.
 */
async function queryHashKey(secrets: ScopedSecrets): Promise<Buffer> {
  // The key is built inside the closure; the secret itself never leaves it.
  const key = await intoKeyPepper(secrets, (pepper) =>
    pepper === void 0 ? void 0 : langWatchQLQueryHashKey(pepper),
  );
  if (key === void 0) {
    throw new ConfigParseError([
      "analytics.queryHashKey ← API_KEY_PEPPER, CREDENTIALS_SECRET or NEXTAUTH_SECRET: none is set",
    ]);
  }
  return key;
}

/** Each organisation's key map mode (ADR-200); a variable naming nobody is warned by name. */
function lwqlKeyMapModes(secrets: ScopedSecrets): Promise<LwqlPrivateKeyMapModes> {
  return secrets.into(AnalyticsModule.secrets.lwqlPrivateKeyMap, (family) => {
    const parsed = parsePrivateKeyMapModes({
      source: Object.fromEntries(family),
      nameOf: privateRouteNameOf,
    });
    for (const variable of parsed.ignored) {
      lwqlLogger.warn(
        { variable },
        "LangWatchQL ignores a key map variable naming no organisation",
      );
    }
    return parsed;
  });
}

/** Each organisation's private reader (ADR-200); a fallback to the pepper or to none is warned. */
function lwqlPrivateReaders(secrets: ScopedSecrets): Promise<LwqlPrivateReaderOf> {
  return secrets.into(AnalyticsModule.secrets.lwqlPrivateReaderPasswords, (family) =>
    intoKeyPepper(secrets, (keyPepper) =>
      privateReaderLookupOf({
        passwords: parsePrivateReaderPasswords({
          source: Object.fromEntries(family),
          nameOf: privateRouteNameOf,
        }),
        keyPepper,
        onFallback: ({ organizationId, fallback }) => {
          if (fallback.kind === "derived") {
            lwqlLogger.warn(
              { organizationId },
              "LangWatchQL signs in to this organisation's private ClickHouse with a reader password derived from the key pepper; set LWQL_PRIVATE_READER_PASSWORD__<label>__<organizationId> so no platform-derived secret reaches it",
            );
            return;
          }
          lwqlLogger.warn(
            {
              organizationId,
              ...(fallback.kind === "refused" ? { variable: fallback.variable } : {}),
            },
            "LangWatchQL has no private reader for this organisation: its reader password variable is blank, shorter than 32 characters, shared with another organisation or names it twice, or neither it nor a key pepper is set; its queries are refused",
          );
        },
      }),
    ),
  );
}

/**
 * The two reads hydration makes, in the Trace peer's own vocabulary: it names
 * traces and threads where hydration names keys.
 */
class TraceApiHydrationSource implements LangWatchQLTraceSource {
  constructor(private readonly traces: TraceApi) {}

  readTraces({
    projectId,
    traceIds,
    protections,
  }: LangWatchQLTraceReadInput): Promise<readonly Trace[]> {
    return this.traces.readTracesWithSpans({
      projectId,
      traceIds: [...traceIds],
      protections: traceProtectionsOf({ protections }),
    });
  }

  readThreadTraces({
    projectId,
    threadKeys,
    protections,
    maxTraces,
  }: LangWatchQLThreadTraceReadInput): Promise<readonly Trace[]> {
    return this.traces.readThreadsTraces({
      projectId,
      threadIds: [...threadKeys],
      protections: traceProtectionsOf({ protections }),
      maxTraces,
    });
  }

  readThreadTraceIds({
    projectId,
    threadKeys,
    maxTraces,
  }: LangWatchQLThreadTraceIdsReadInput): Promise<readonly ThreadTraceIds[]> {
    return this.traces.readThreadsTraceIds({ projectId, threadIds: [...threadKeys], maxTraces });
  }
}

/**
 * Both doors' shapes are declared in the `implements` clause, not left to agree by
 * attention: a transport reaches this object through the operations-only feature-API
 * proxy, so an unserved operation is a runtime `TypeError`, not a caught type error.
 */
export class AnalyticsModule
  implements AnalyticsApiContract, AnalyticsQueryApi, AnalyticsLegacyApi
{
  static readonly contract = AnalyticsApiToken;
  static readonly dependencies = {
    featureFlags: FeatureFlagApi,
    authz: AuthzApi,
    dataPrivacy: DataPrivacyApi,
    projects: ProjectApi,
    plans: EntitlementApi,
    /** Every app-function value is one of this peer's traces, rendered by it. */
    traces: TraceApi,
    retention: DataRetentionApi,
  };
  static readonly config = analyticsServerConfig;
  /**
   * The restricted identity's password and the PostgreSQL reader's (ADR-132), and the chain the
   * LangWatchQL query-hash key derives from.
   */
  static readonly secrets = {
    lwqlClickHousePassword: Secret.load("LWQL_CLICKHOUSE_PASSWORD", { optional: true }),
    lwqlPostgresReaderPassword: Secret.load("LWQL_POSTGRES_READER_PASSWORD", { optional: true }),
    queryHashKey: apiKeyPepper,
    queryHashKeyFallback: credentialsSecret,
    queryHashKeyLastFallback: sessionSecret,
    /** `LWQL_PRIVATE_READER_PASSWORD__<label>__<orgId>`: each private instance's own password. */
    lwqlPrivateReaderPasswords: Secret.family(LWQL_PRIVATE_READER_PASSWORD_ENV_PREFIX),
    /** `LWQL_PRIVATE_KEY_MAP__<label>__<orgId>`: `pushed` or `postgres`, never a secret. */
    lwqlPrivateKeyMap: Secret.family(LWQL_PRIVATE_KEY_MAP_ENV_PREFIX),
    /** `CLICKHOUSE_SERVER_KIND__<label>__<orgId>`: `managed` or `self-run`, never a secret. */
    clickhouseServerKind: storesOwner.secrets.clickhouseServerKinds,
  } as const;

  static async create(setup: AnalyticsSetup): Promise<AnalyticsModule> {
    const { langWatchQl, evaluations } = setup.repositories;
    // Data retention owns the default retention days; a second claim refuses the process.
    const evaluationRepository = evaluations.open({
      defaultRetentionDays: () => setup.dependencies.retention.getPlatformDefaultRetentionDays(),
    });
    const analytics = AnalyticsServiceClass.create({
      repository: setup.repositories.analytics,
      evaluationRepository,
      authz: setup.dependencies.authz,
      tenantLimiter: new InProcessTenantStatementLimiter({
        maxConcurrent: setup.config.tenantAnalyticsConcurrency,
        maxQueued: TENANT_ANALYTICS_MAX_QUEUED,
        waitTimeoutMs: TENANT_ANALYTICS_WAIT_TIMEOUT_MS,
        metricsInstance: TENANT_ANALYTICS_METRICS_INSTANCE,
        telemetry: new StatementBoundTelemetry(),
        overloadErrorFactory: new OverloadedRefusal(),
      }),
      maxMembers: setup.config.langwatchQl.aggregateMaxMembers,
      spanAnalyticsFloor: SpanAnalyticsFloorReadService.create({
        read: () => setup.dependencies.traces.getSpanAnalyticsFloor(),
      }),
      removedTraceHolders: setup.dependencies.traces,
      traceRemovalHolds: setup.repositories.traceRemovalHolds,
      tripwire: LoggingAnalyticsTripwireService.create({
        isEnabled: (projectId) =>
          setup.dependencies.featureFlags.isEnabled(ANALYTICS_READ_TRIPWIRE_FLAG, {
            kind: "project",
            projectId,
          }),
      }),
    });
    const credentials = await lwqlCredentials({
      secrets: setup.secrets,
      settings: setup.config.langwatchQl,
    });
    const lwqlConfig = {
      ...setup.config.langwatchQl,
      accessModelMode: credentials.accessModelMode,
    };
    const { admin, postgres, database } = langWatchQl;
    const target = admin.configured
      ? LangWatchQLConnectionService.create().applyTargetOverrides({
          target: admin.target,
          explicitUrl: lwqlConfig.url,
          explicitDatabase: lwqlConfig.database,
        })
      : { available: false as const };
    const connection: LangWatchQLConnection | null =
      target.available && credentials.clickHousePassword !== undefined
        ? {
            url: target.url,
            database: target.database,
            username:
              lwqlConfig.username ??
              (credentials.isDerived
                ? derivedRestrictedUser({ database: target.database })
                : LWQL_CONNECTION_DEFAULTS.restrictedUser),
            tenantSetting: lwqlConfig.tenantSetting ?? LWQL_CONNECTION_DEFAULTS.tenantSetting,
            password: credentials.clickHousePassword,
          }
        : null;
    const lwqlProvisioning =
      admin.configured && admin.statements !== null && postgres.configured && connection
        ? lwqlProvisioningOperations({
            admin,
            postgres,
            database,
            connection,
            readerPassword: credentials.postgresReaderPassword,
            isDerived: credentials.isDerived,
            settings: lwqlConfig,
            projectKeys: setup.dependencies.projects,
          })
        : LWQL_UNAVAILABLE;
    const hydration = LangWatchQLHydrationService.create({
      reads: LangWatchQLHydrationReadService.create({
        traces: new TraceApiHydrationSource(setup.dependencies.traces),
      }),
      compute: LangWatchQLHydrationComputeService.create({ renderer: setup.dependencies.traces }),
      // The page is a pass: the statement re-validated, then read inside its wrapper.
      runner: { executeLangWatchQLPass: (input) => app.executeLangWatchQLPass(input) },
    });
    const runTelemetry = LangWatchQLRunTelemetryService.create({
      queryHashKey: await queryHashKey(setup.secrets),
    });
    const privateReader = await lwqlPrivateReaders(setup.secrets);
    const keyMapModes = await lwqlKeyMapModes(setup.secrets);
    const serverKinds = await setup.secrets.into(
      AnalyticsModule.secrets.clickhouseServerKind,
      (family) => parseServerKinds(Object.fromEntries(family)),
    );
    const keyMapModeOfOrganisation = ({ organizationId }: { organizationId: string }) =>
      keyMapModeOf({ organizationId, parsed: keyMapModes });
    const router = connection
      ? RoutedLangWatchQLExecutorRepository.create({
          connection,
          route: langWatchQl.routeTenantSet,
          createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
          privateReader,
          keyMapModeOf: keyMapModeOfOrganisation,
          serverKindOf: ({ organizationId }) =>
            serverKindOf({ organizationId, parsed: serverKinds }),
          localKeyMap: LwqlLocalKeyMapService.create({
            openRepository: ({ url }) => {
              const { statements, close } =
                ClickHouseLangWatchQLProvisioningRepository.openStatements({
                  url,
                  requestTimeoutMs: KEY_ROWS_REQUEST_TIMEOUT_MS,
                });
              return {
                repository: LwqlLocalKeyMapClickHouseRepository.create({ statements }),
                close,
              };
            },
          }),
        })
      : null;
    const lwqlPlacement = LangWatchQLPlacementGateService.create({
      placement: setup.repositories.lwqlPlacement,
      target: lwqlTargetOf({ connection }),
      accessModel: lwqlAccessModelProbe({ admin, connection }),
      privateAccessModel: lwqlPrivateAccessModelProbe({
        router,
        keyMapModeOf: keyMapModeOfOrganisation,
        projects: setup.dependencies.projects,
      }),
      answers: setup.repositories.lwqlAccessModelAnswer,
      conflicts: setup.repositories.lwqlKeyMapConflicts,
      keyMapModeOf: keyMapModeOfOrganisation,
    });
    const langWatchQL = LangWatchQLServiceClass.create({
      executor: router,
      placement: lwqlPlacement,
      database: connection?.database ?? DEFAULT_LWQL_DATABASE,
      hydration,
      judging: setup.channels.judge,
      runTelemetry,
      releaseFlags: LangWatchQLReleaseFlagsService.lookupOver({
        featureFlags: setup.dependencies.featureFlags,
        projects: setup.dependencies.projects,
      }),
    });
    setup.resources.own("Analytics LangWatchQL identity", () => langWatchQL.close());
    const app = new AnalyticsModule(
      {
        traceErasure: AnalyticsTraceErasureService.create({ evaluations: evaluationRepository }),
        analytics,
        hydration,
        filterOptions: FilterService.create({ repository: setup.repositories.filterOptions }),
        langWatchQL,
        runTelemetry,
        featureFlags: setup.dependencies.featureFlags,
        authz: setup.dependencies.authz,
        dataPrivacy: setup.dependencies.dataPrivacy,
        projects: setup.dependencies.projects,
        instantEvals: setup.channels.judge,
        lwqlBounds: LangWatchQLBoundsService.create({
          entitlement: setup.dependencies.plans,
          projects: setup.dependencies.projects,
          rateLimits: setup.repositories.rateLimits,
        }),
        traces: setup.dependencies.traces,
        appFunctionStore: setup.repositories.appFunctionStore,
        recency: setup.repositories.recency,
        attributeKeys: setup.repositories.attributeKeys,
        lwqlProvisioning,
        lwqlPlacement,
        lwqlKeyMap: LwqlKeyMapService.create({
          projects: setup.dependencies.projects,
          ...(admin.configured && admin.statements !== null && connection
            ? {
                target: {
                  connection,
                  sourceDatabase: admin.target.database,
                  repository: LwqlKeyMapClickHouseRepository.create({
                    statements: admin.statements,
                  }),
                },
              }
            : {}),
        }),
        lwqlKeyMapPush: LwqlKeyMapPushService.create({
          projects: setup.dependencies.projects,
          targets: LwqlRoutedPushTargetsService.create({
            route: langWatchQl.routeTenantSet,
            openRepository: ({ url }) => {
              const { statements, close } =
                ClickHouseLangWatchQLProvisioningRepository.openStatements({
                  url,
                  requestTimeoutMs: KEY_ROWS_REQUEST_TIMEOUT_MS,
                });
              return {
                repository: LwqlPushedKeyMapClickHouseRepository.create({ statements }),
                close,
              };
            },
          }),
          conflicts: setup.repositories.lwqlKeyMapConflicts,
          keyMapModeOf: keyMapModeOfOrganisation,
        }),
        lwqlKeyMapConflicts: setup.repositories.lwqlKeyMapConflicts,
        lwqlPushedOrganizationIds: pushedOrganizationIds({ parsed: keyMapModes }),
        ...(lwqlConfig.aggregateMaxMembers === undefined
          ? {}
          : { lwqlAggregateMaxMembers: lwqlConfig.aggregateMaxMembers }),
      },
      setup.config.publicBaseUrl,
    );

    return app;
  }

  #dependencies: AnalyticsAppDependencies;
  #publicBaseUrl: string | undefined;
  #widgetAccess: DashboardWidgetAccessService;
  #hydration: LangWatchQLHydrationService;
  #queryScope: LangWatchQLQueryScopeService;
  #readableProjects: LangWatchQLReadableProjectsService;
  #aggregateScope: LangWatchQLAggregateScopeService;
  #runScope: LangWatchQLRunScopeService;
  #protections: WorkbenchProtectionsService;
  readonly #statementDescription = LangWatchQLStatementDescriptionService.create();
  #validationReport: LangWatchQLValidationReportService;
  #spanAnalyticsFloor: SpanAnalyticsFloorReadService;

  /** analytics_trace_removal_holds: voids cached answers once a project's traces are removed. */
  traceRemovalHoldsPipeline(): AnalyticsTraceRemovalHoldsPipeline {
    return buildAnalyticsTraceRemovalHoldsPipeline({ analytics: this.#dependencies.analytics });
  }

  /** analytics_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline(): AnalyticsTraceErasurePipeline {
    return this.#traceErasure().pipeline;
  }

  connectTraceErasure(commands: EventingCommands<AnalyticsTraceErasurePipeline>): void {
    this.#traceErasure().connect(commands);
  }

  #traceErasure(): AnalyticsTraceErasureService {
    const { traceErasure } = this.#dependencies;
    if (!traceErasure) throw new Error("This analytics app was composed without its trace erasure");
    return traceErasure;
  }

  private constructor(dependencies: AnalyticsAppDependencies, publicBaseUrl: string | undefined) {
    this.#dependencies = dependencies;
    this.#queryScope = LangWatchQLQueryScopeService.create(dependencies);
    this.#readableProjects = LangWatchQLReadableProjectsService.create(dependencies);
    this.#aggregateScope = LangWatchQLAggregateScopeService.create({
      projects: dependencies.projects,
      ...(dependencies.lwqlAggregateMaxMembers === undefined
        ? {}
        : { maxMembers: dependencies.lwqlAggregateMaxMembers }),
    });
    this.#runScope = LangWatchQLRunScopeService.create({
      queryScope: this.#queryScope,
      aggregateScope: this.#aggregateScope,
      readable: this.#readableProjects,
      bounds: dependencies.lwqlBounds,
    });
    this.#protections = WorkbenchProtectionsService.create(dependencies);
    this.#validationReport = LangWatchQLValidationReportService.create({
      langWatchQL: dependencies.langWatchQL,
      protections: this.#protections,
    });
    this.#publicBaseUrl = publicBaseUrl;
    this.#widgetAccess = DashboardWidgetAccessService.create(dependencies);
    this.#hydration = dependencies.hydration;
    this.#spanAnalyticsFloor = SpanAnalyticsFloorReadService.create({
      read: () => dependencies.traces.getSpanAnalyticsFloor(),
    });
  }

  /** Who owns the LangWatchQL access model now; the reconvergence watch probes this. */
  probeLwqlAccessModelOwner(): Promise<LwqlAccessModelOwner> {
    return this.#dependencies.lwqlProvisioning.probeOwner();
  }

  /** Stores the access model's answer for every gate in the fleet; the reconvergence check asks. */
  refreshLwqlAccessModelAnswer(): Promise<void> {
    return this.#dependencies.lwqlPlacement.refreshAccessModelAnswer();
  }

  /** Adds the reader profile's FINAL setting where it is missing (SQL mode only); never throws. */
  keepLwqlReaderProfile(): Promise<void> {
    return this.#dependencies.lwqlProvisioning.keepReaderProfile();
  }

  /** Re-provisions the access model once a config store released it (SQL mode only). */
  convergeLwqlAccessModel(): Promise<void> {
    return this.#dependencies.lwqlProvisioning.converge();
  }

  /** What rendered mode's app-owned objects lack now, from catalog reads; empty in SQL mode. */
  findLwqlAppOwnedDrift(): Promise<LwqlAppOwnedDrift> {
    return this.#dependencies.lwqlProvisioning.findAppOwnedDrift();
  }

  /** Converges the halves the drift names, never the config store's entities; throws on failure. */
  convergeLwqlAppOwnedObjects(drift: LwqlAppOwnedDrift): Promise<void> {
    return this.#dependencies.lwqlProvisioning.convergeAppOwned(drift);
  }

  /** The `analytics:fill-lwql-project-keys` step's body: each project's missing key-map row. */
  fillLwqlProjectKeys(input: { dryRun: boolean }): Promise<LwqlProjectKeyFillReport> {
    return this.#dependencies.lwqlProvisioning.fillProjectKeys(input);
  }

  /** Writes a created project's key-map row; throws on a failed insert so the queue retries. */
  syncLwqlKeyMapRow(input: { projectId: string }): Promise<void> {
    return this.#dependencies.lwqlKeyMap.syncProject(input);
  }

  /**
   * Pushes the organisation's key map to its own server. `throw` lets the outbox retry an
   * event-driven push; `warn` logs a periodic one's failure and returns.
   */
  pushLwqlKeyMap(input: {
    organizationId: string;
    onFailure: "throw" | "warn";
  }): Promise<LwqlKeyMapPushOutcome> {
    return this.#dependencies.lwqlKeyMapPush.push(input);
  }

  /** The organisations whose key map is in pushed mode, for the 5-minute push to visit. */
  findPushedLwqlOrganizationIds(): readonly string[] {
    return this.#dependencies.lwqlPushedOrganizationIds;
  }

  /** Clears an organisation's key map conflict marker, once its foreign row is deleted. */
  clearLwqlKeyMapConflict(input: { organizationId: string }): Promise<void> {
    return this.#dependencies.lwqlKeyMapConflicts.clear(input);
  }

  /** Whether the project's key-map row is there, written first when missing; never throws. */
  ensureLwqlKeyMapRow(input: Readonly<{ projectId: string }>): Promise<boolean> {
    return this.#dependencies.lwqlKeyMap.ensureProject(input);
  }

  /**
   * The series behind every analytics chart and every dashboard graph card. A read with no
   * proof (a scheduled report, a graph alert) on an aggregate is refused by name before any
   * read: it would count the aggregate's own empty tenant and say zero (ADR-177 v4.15).
   */
  async getTimeseries(
    input: AnalyticsTimeseriesInput,
    options?: AnalyticsTimeseriesReadOptions,
  ): Promise<AnalyticsTimeseriesResult> {
    if (!options?.authorization) {
      const project = await this.#dependencies.projects.findById(input.projectId);
      if (project && isAggregateProjectKind(project.kind)) {
        throw new AggregateUnattendedReadError();
      }
    }
    // A report or an alert reads for no one, and hides restricted values where it sends them.
    if (options?.authorization || options?.isShownToPeople) {
      await this.#refuseRestricted({
        projectId: input.projectId,
        reads: chartAttributeReads(input),
        authorization: options.authorization,
      });
    }
    const { authorization } = options ?? {};
    if (!authorization || input.excludeOrigins?.length) {
      return this.#dependencies.analytics.getTimeseries(input, options);
    }
    const { projectId } = input;
    const hiddenAttributes = await this.#hiddenAttributesFor({ projectId, authorization });
    const shown = withFixedOrigins({ input, hiddenAttributes });
    return this.#dependencies.analytics.getTimeseries(shown, options);
  }

  /** The retrieval documents a project's traces cite most. */
  async getTopUsedDocuments(
    input: AnalyticsReadInput,
    options: CostReadOptions,
  ): Promise<AnalyticsTopDocumentsResult> {
    await this.#refuseRestrictedFilters({ ...input, ...options });
    const protections = await this.#protectionsFor({ projectId: input.projectId, ...options });
    if (!canReadDocuments(protections)) {
      refuseRestrictedFields({ fields: ["documents"], protections });
    }
    return this.#dependencies.analytics.getTopUsedDocuments(input, options);
  }

  /** The thumbs and comments left on the project's messages. */
  async getFeedbacks(
    input: AnalyticsReadInput,
    options: CostReadOptions,
  ): Promise<AnalyticsFeedbacksResult> {
    await this.#refuseRestrictedFilters({ ...input, ...options });
    const [hiddenAttributes, feedbacks] = await Promise.all([
      this.#hiddenAttributesFor({ projectId: input.projectId, ...options }),
      this.#dependencies.analytics.getFeedbacks(input, options),
    ]);
    const events = feedbacks.events.map((event) =>
      visibleFeedbackEvent({ event, hiddenAttributes }),
    );
    return { ...feedbacks, events };
  }

  /** The same feedbacks, newest first, one bounded page at a time. */
  async getFeedbacksPage(
    input: AnalyticsReadInput & AnalyticsFeedbacksPageParams,
    options: CostReadOptions,
  ): Promise<AnalyticsFeedbacksPageResult> {
    await this.#refuseRestrictedFilters({ ...input, ...options });
    const [hiddenAttributes, page] = await Promise.all([
      this.#hiddenAttributesFor({ projectId: input.projectId, ...options }),
      this.#dependencies.analytics.getFeedbacksPage(input, options),
    ]);
    const events = page.events.map((event) => visibleFeedbackEvent({ event, hiddenAttributes }));
    return { ...page, events };
  }

  /**
   * The values one filter field can offer, narrowed by every OTHER filter already applied
   * — never by the field's own selection, or the picker could only re-offer what's already
   * chosen. Forgetting this exclusion wouldn't fail; it would quietly narrow the answer.
   */
  async filterOptions(
    request: AnalyticsFilterOptionsRequest,
    { authorization }: { authorization: Authorization },
  ): Promise<AnalyticsFilterOption[]> {
    if (filterFieldRequiresKey(request.field) && !request.key) {
      throw new ValidationError(`Field ${request.field} requires a key to be defined`);
    }
    if (filterFieldRequiresSubkey(request.field) && !request.subkey) {
      throw new ValidationError(`Field ${request.field} requires a subkey to be defined`);
    }
    const hiddenAttributes = readsAttributes(request)
      ? await this.#hiddenAttributesFor({ projectId: request.projectId, authorization })
      : [];
    if (isPickerHidden({ request, hiddenAttributes })) return [];
    const scopeFilters = Object.fromEntries(
      Object.entries(request.filters ?? {}).filter(([name]) => name !== request.field),
    );
    await this.#refuseRestrictedFilters({
      projectId: request.projectId,
      filters: scopeFilters,
      authorization,
    });
    const floorField = await this.#spanAnalyticsFloor.floorFieldFor(
      request.field === "spans.type" || filtersReadSpanType(scopeFilters),
    );
    // Trace owns the filter grammar because it owns the tables the scope reads. The picker
    // reads through the proof's fence, so the scope names no tenant of its own.
    const scope = this.#dependencies.traces.translateLegacyFilters({
      filters: scopeFilters,
      fenced: true,
      ...floorField,
    });

    const options = await this.#dependencies.filterOptions.getFilterOptions({
      projectId: request.projectId,
      field: request.field,
      ...(request.query === undefined ? {} : { query: request.query }),
      ...(request.key === undefined ? {} : { key: request.key }),
      ...(request.subkey === undefined ? {} : { subkey: request.subkey }),
      startDate: request.startDate,
      endDate: request.endDate,
      scope,
      authorization,
      ...floorField,
    });
    return visibleOptions({ request, options, hiddenAttributes });
  }

  /** What the data-privacy rules leave this reader, or the project when no one reads. */
  #protectionsFor({
    projectId,
    authorization,
  }: {
    projectId: string;
    authorization: Authorization | undefined;
  }): Promise<LangWatchQLProtections> {
    const principal = authorization?.principal;
    if (authorization && principal?.type === "user") {
      return this.resolveProtections({ userId: principal.id, projectId, authorization });
    }
    return this.#protections.resolveProjectProtections({
      projectId,
      ...(authorization ? { authorization } : {}),
      ...(principal?.type === "apiKey" ? { apiKeyId: principal.id } : {}),
    });
  }

  /** The attributes the data-privacy rules restrict from this reader, or from the project. */
  async #hiddenAttributesFor(input: {
    projectId: string;
    authorization: Authorization | undefined;
  }): Promise<readonly string[]> {
    const { hiddenAttributes = [] } = await this.#protectionsFor(input);
    return hiddenAttributes;
  }

  /** Refuses a read by an attribute restricted from its reader, whose rules are read only then. */
  async #refuseRestricted({
    projectId,
    reads,
    authorization,
  }: {
    projectId: string;
    reads: readonly FilterAttributeRead[];
    authorization: Authorization | undefined;
  }): Promise<void> {
    if (reads.length === 0) return;
    const protections = await this.#protectionsFor({ projectId, authorization });
    const { hiddenAttributes = [] } = protections;
    const fields = findRestrictedFields({ reads, hiddenAttributes });
    if (fields.length > 0) refuseRestrictedFields({ fields, protections });
  }

  #refuseRestrictedFilters({
    projectId,
    filters,
    authorization,
  }: {
    projectId: string;
    filters?: Readonly<Record<string, unknown>> | undefined;
    authorization: Authorization;
  }): Promise<void> {
    const reads = chartAttributeReads({ filters });
    return this.#refuseRestricted({ projectId, reads, authorization });
  }

  /**
   * Whether this deployment has a LangWatchQL identity to run statements as. A
   * deployment without one can still describe the catalogue, which is why the
   * workbench gates its navigation on this rather than on the schema.
   */
  isLangWatchQLAvailable(): boolean {
    return this.#dependencies.langWatchQL.available;
  }

  /** When the project's newest row of one source since `since` occurred; empty when none did. */
  findLastOccurredAt(input: {
    readonly projectId: string;
    readonly source: AnalyticsMetricSource;
    readonly since: Instant;
    readonly excludeOrigins?: readonly string[];
    readonly excludeConversationIds?: readonly string[];
  }): Promise<Instant[]> {
    return this.#dependencies.recency.findLastOccurredAt(input);
  }

  /** Whether every replica would see the app functions; empty where the server did not say. */
  async findAppFunctionsProvisionable(): Promise<boolean[]> {
    return (await this.#dependencies.appFunctionStore.findProbe()).map(canProvisionAppFunctions);
  }

  /** The database this deployment's LangWatchQL views live in. */
  langWatchQLDatabase(): string {
    return this.#dependencies.langWatchQL.database;
  }

  /** The datasets and columns one member's protections unlock. */
  async describeLangWatchQLSchema(
    input: Readonly<{ projectId: string; protections: LangWatchQLProtections }>,
  ): Promise<LangWatchQLSchema> {
    return this.#dependencies.langWatchQL.describeSchema({
      protections: input.protections,
      isInstantEvalsEnabled: await this.#isInstantEvalsEnabled(input.projectId),
    });
  }

  /**
   * The SQL half is withheld rather than hidden from a caller that cannot run
   * it — `/schema` refuses such a key — while the filter half is answered in
   * full either way. See ADR-154.
   */
  describeQueryReference(
    input: Readonly<{
      projectId: string;
      protections: LangWatchQLProtections;
      canRunLangWatchQL: boolean;
    }>,
  ): Promise<QueryReference> {
    return this.#queryReference({
      protections: input.protections,
      canRunLangWatchQL: input.canRunLangWatchQL,
      schema: () =>
        this.describeLangWatchQLSchema({
          projectId: input.projectId,
          protections: input.protections,
        }),
    });
  }

  /**
   * One statement over every project this key may read, or the one `projectId` names, counted
   * against each of their windows first. An empty scope still runs, and reads zero rows.
   */
  async runLangWatchQLForKey(
    input: Readonly<
      {
        reach: LangWatchQLKeyReach;
        door?: LangWatchQLKeyDoor;
        signal?: AbortSignal;
      } & LangWatchQLKeyStatementRequest
    >,
  ): Promise<LangWatchQLQueryResult> {
    // The caller, on its runs that answer and on those refused before the engine.
    const telemetry = keyRunTelemetry({ reach: input.reach, door: input.door ?? "rest_api" });
    const resolved: ResolvedRun = { projectIds: undefined, target: "shared" };
    try {
      return await this.#runLangWatchQLForKey({ ...input, telemetry, resolved });
    } catch (error) {
      this.#dependencies.runTelemetry.recordFailed({
        telemetry,
        sql: input.sql,
        error,
        // A wide key names no project on its own, so the resolved scope speaks when it finished.
        projectIds:
          resolved.projectIds ??
          langWatchQLRunProjectIds({
            own: [...keyReachProjectIds({ reach: input.reach }), input.projectId],
            named: input.projects,
          }),
        target: resolved.target,
      });
      throw error;
    }
  }

  async #runLangWatchQLForKey(
    input: Readonly<
      {
        reach: LangWatchQLKeyReach;
        signal?: AbortSignal;
        telemetry: LangWatchQLRunTelemetry;
        resolved: ResolvedRun;
      } & LangWatchQLKeyStatementRequest
    >,
  ): Promise<LangWatchQLQueryResult> {
    const { reach, projectId, projects: asked, sql, parameters, timeWindow } = input;
    const { granularitySeconds, sources, timeZone, signal } = input;
    const { named: wanted, all } = this.#runScope.select({ projectId, projects: asked });
    const { projects, protections } = all
      ? await this.#queryScope.resolveAll({ reach })
      : await this.#queryScope.resolve({
          reach,
          requireProjects: true,
          ...(wanted === undefined ? {} : { projects: wanted }),
        });
    input.resolved.projectIds = projects.map(({ id }) => id);
    for (const project of projects) {
      await this.#dependencies.lwqlBounds.assertQueryWithinBounds({ projectId: project.id });
    }

    return this.#dependencies.langWatchQL.executeForProjects({
      projects,
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      ...(granularitySeconds === undefined ? {} : { granularitySeconds }),
      ...(sources ? { sources } : {}),
      ...(timeZone ? { timeZone } : {}),
      ...(signal ? { signal } : {}),
      telemetry: input.telemetry,
      placement: input.resolved,
      isInstantEvalsEnabled:
        statementMightCallEvalFunction(sql) &&
        keyMaySpend(reach) &&
        (await this.#isInstantEvalsEnabledFor({ projects })),
    });
  }

  /** The catalogue as this key sees it: gated to the strictest of its readable projects. */
  async describeLangWatchQLSchemaForKey(
    input: Readonly<{ reach: LangWatchQLKeyReach }>,
  ): Promise<LangWatchQLSchema> {
    return this.#schemaFor(await this.#queryScope.resolve(input), input.reach);
  }

  /**
   * Both query languages, the SQL half open when the key clears `analytics:view` where it
   * resolved AND reads at least one project; saying so points any other key at the filter.
   */
  async describeQueryReferenceForKey(
    input: Readonly<{ reach: LangWatchQLKeyReach }>,
  ): Promise<QueryReference> {
    const scope = await this.#queryScope.resolve(input);
    const holdsQueryPermission = await this.#queryScope.holdsQueryPermission(input);

    return this.#queryReference({
      protections: scope.protections,
      canRunLangWatchQL: holdsQueryPermission && scope.projects.length > 0,
      schema: () => this.#schemaFor(scope, input.reach),
    });
  }

  async #schemaFor(
    scope: LangWatchQLQueryScope,
    reach?: LangWatchQLKeyReach,
  ): Promise<LangWatchQLSchema> {
    return this.#dependencies.langWatchQL.describeSchema({
      protections: scope.protections,
      isInstantEvalsEnabled:
        (reach === undefined || keyMaySpend(reach)) &&
        (await this.#isInstantEvalsEnabledFor(scope)),
    });
  }

  /** A judged column is charged to one project, so the gate opens only for a scope of one. */
  async #isInstantEvalsEnabledFor(
    scope: Pick<LangWatchQLQueryScope, "projects">,
  ): Promise<boolean> {
    const [sole, ...others] = scope.projects;
    if (!sole || others.length > 0) return false;

    return this.#isInstantEvalsEnabled(sole.id);
  }

  async #queryReference(
    input: Readonly<{
      protections: LangWatchQLProtections;
      canRunLangWatchQL: boolean;
      schema: () => Promise<LangWatchQLSchema>;
    }>,
  ): Promise<QueryReference> {
    const database = this.langWatchQLDatabase();

    return buildQueryReference({
      protections: input.protections,
      lwqlEnabled: input.canRunLangWatchQL,
      schema: input.canRunLangWatchQL
        ? await input.schema()
        : { database, functions: [], views: [], appFunctions: [] },
      limits: {
        maxStatementLength: MAX_LWQL_LENGTH,
        maxRowsReturned: DEFAULT_LWQL_RESULT_LIMITS.maxRows,
        maxResultBytes: DEFAULT_LWQL_RESULT_LIMITS.maxResultBytes,
        maxExecutionTimeSeconds: DEFAULT_LWQL_RESOURCE_LIMITS.maxExecutionTimeSeconds,
      },
      traceFilterExamples: TRACE_FILTER_EXAMPLES,
    });
  }

  /**
   * Runs one submitted statement as written, counted against the project's window first so an
   * over-limit caller never reaches the engine. On an aggregate it runs under the proof's members'
   * keys, each from where its grant opens, and is still counted once, against the aggregate.
   */
  async executeLangWatchQL(
    input: LangWatchQLExecuteInput & Readonly<{ authorization?: Authorization }>,
  ): Promise<LangWatchQLQueryResult> {
    const resolved: ResolvedRun = { projectIds: undefined, target: "shared" };
    try {
      return await this.#executeLangWatchQL({ ...input, resolved });
    } catch (error) {
      // Every refusal on the way counts, the window and the project scope included, not only
      // the database's: a gate that turns most widget runs away is the failure worth an alert.
      this.#dependencies.runTelemetry.recordFailed({
        telemetry: input.telemetry,
        sql: input.sql,
        error,
        // The resolved scope speaks when it finished; a run refused earlier names what it asked.
        projectIds:
          resolved.projectIds ??
          langWatchQLRunProjectIds({ own: [input.project.id], named: input.projects }),
        target: resolved.target,
      });
      throw error;
    }
  }

  async #executeLangWatchQL(
    input: LangWatchQLExecuteInput &
      Readonly<{ authorization?: Authorization; resolved: ResolvedRun }>,
  ): Promise<LangWatchQLQueryResult> {
    const { authorization, project, projects: asked, userId, resolved, rateBudget, ...run } = input;
    const selection = this.#runScope.select({ projects: asked });
    const scope = await this.#runScope.resolve({
      authorization,
      project,
      selection,
      userId,
      ...(rateBudget === undefined ? {} : { rateBudget }),
    });
    if (scope.kind !== "own") resolved.projectIds = scope.projects.map(({ id }) => id);

    if (scope.kind === "aggregate") {
      // A judged column is charged to one project, so an aggregate's statement may call none.
      return this.#dependencies.langWatchQL.executeForProjects({
        ...run,
        projects: scope.projects,
        memberWindows: scope.memberWindows,
        isInstantEvalsEnabled: false,
        placement: resolved,
      });
    }
    if (scope.kind === "named") {
      return this.#dependencies.langWatchQL.executeForProjects({
        ...run,
        projects: scope.projects,
        protections: scope.protections,
        isInstantEvalsEnabled: false,
        placement: resolved,
      });
    }

    // Resolved before the engine validates, because whether an eval function
    // may be called is part of that verdict — and only for a statement that
    // names one, since the answer costs a call into Instant Evals.
    const isInstantEvalsEnabled =
      statementMightCallEvalFunction(input.sql) &&
      (await this.#isInstantEvalsEnabled(input.project.id));

    return this.#dependencies.langWatchQL.executeForProjects({
      ...run,
      projects: [project],
      isInstantEvalsEnabled,
      placement: resolved,
    });
  }

  async assertProjectsReadable(input: {
    userId?: string;
    reach?: LangWatchQLKeyReach;
    projectIds: readonly string[];
    anchorProjectId: string;
  }): Promise<void> {
    const { userId, reach, projectIds, anchorProjectId } = input;
    if (reach !== undefined) {
      await this.#queryScope.assertReadableByKey({ reach, projectIds });
    } else if (userId !== undefined) {
      await this.#queryScope.readableByMember({ userId, projectIds, anchorProjectId });
    } else {
      throw new LangWatchQLProjectNotFoundError();
    }
  }

  /**
   * One instant-eval read. The eval gate is the caller's answer, never this module's flag read:
   * Instant Evals owns that rule. @see modules/instant-eval/specs/instant-eval-opt-in.feature
   */
  executeLangWatchQLPass(input: LangWatchQLPassInput): Promise<LangWatchQLQueryResult> {
    return this.#dependencies.langWatchQL.executePass(input);
  }

  assertLangWatchQLWithinBounds({
    projectId,
    budget,
  }: Readonly<{ projectId: string; budget?: LangWatchQLRateBudget }>): Promise<void> {
    return this.#dependencies.lwqlBounds.assertQueryWithinBounds({
      projectId,
      ...(budget === undefined ? {} : { budget }),
    });
  }

  /**
   * Whether a member's own statement may call an eval function: Instant Evals' answer, so an own
   * decision model or an opted-in organization counts, not the release flag alone.
   */
  #isInstantEvalsEnabled(projectId: string): Promise<boolean> {
    return this.#dependencies.instantEvals.isEnabled({ projectId });
  }

  upsertEvaluationAnalytics(input: AnalyticsEvaluationUpsertInput): Promise<void> {
    return this.#dependencies.analytics.upsertEvaluationAnalytics(input);
  }

  upsertEvaluationAnalyticsBatch(input: AnalyticsEvaluationUpsertInput[]): Promise<void> {
    return this.#dependencies.analytics.upsertEvaluationAnalyticsBatch(input);
  }

  findEvaluationAnalytics(
    input: AnalyticsEvaluationReadInput,
  ): Promise<{ row: AnalyticsEvaluationRow; appliedEventIds: string[] } | null> {
    return this.#dependencies.analytics.findEvaluationAnalytics(input);
  }

  appendEvaluationAnalyticsRollup(input: AnalyticsEvaluationRollupAppendInput): Promise<void> {
    return this.#dependencies.analytics.appendEvaluationAnalyticsRollup(input);
  }

  appendEvaluationAnalyticsRollupBatch(
    input: AnalyticsEvaluationRollupAppendBatchInput,
  ): Promise<void> {
    return this.#dependencies.analytics.appendEvaluationAnalyticsRollupBatch(input);
  }

  /**
   * The extraction half of a judged plan: the same rows with every judged
   * column holding the text rather than a verdict. No judge is called, so
   * reading what a run would judge never costs what judging it costs.
   */
  hydrateLangWatchQLTexts(
    input: LangWatchQLTextHydrationInput,
  ): Promise<readonly Record<string, unknown>[]> {
    return this.#hydration.hydrateTexts(input);
  }

  hydrateLangWatchQLTextPage(input: LangWatchQLTextHydrationInput): Promise<LangWatchQLTextPage> {
    return this.#hydration.hydrateTextPage(input);
  }

  validateLangWatchQL(input: LangWatchQLValidationInput): LangWatchQLAcceptedStatement {
    return this.#dependencies.langWatchQL.validate(input);
  }

  /**
   * Judged with the project's own protections, less the cost its saver may not see. The tools gate
   * is included, unless it is judged as a background run. LangWatch's own statement meets no rule.
   */
  async describeLangWatchQLStatement(
    input: Readonly<{
      projectId: string;
      sql: string;
      saver?: LangWatchQLStatementSaver;
      isBackgroundRun?: boolean;
      isSystemStatement?: boolean;
    }>,
  ): Promise<LangWatchQLStatementDescription> {
    const { projectId, sql, saver, isBackgroundRun = false, isSystemStatement = false } = input;
    const protections = isSystemStatement
      ? await this.#protections.resolveSystemStatementProtections({ projectId })
      : await this.#protections.resolveSavedStatementProtections({
          projectId,
          saver,
          isBackgroundRun,
        });
    const isInstantEvalsEnabled =
      statementMightCallEvalFunction(sql) && (await this.#isInstantEvalsEnabled(projectId));
    return this.#statementDescription.describe({
      sql,
      validate: ({ timeWindow }) =>
        this.#dependencies.langWatchQL.validate({
          projectId,
          protections,
          sql,
          timeWindow,
          isInstantEvalsEnabled,
        }),
    });
  }

  /** Literal attribute keys a statement reads that no recent row carries; empty on any doubt. */
  findLangWatchQLUnseenAttributes(input: {
    projectId: string;
    sql: string;
    since: Instant;
  }): Promise<string[]> {
    return LangWatchQLUnseenAttributesService.create({
      attributeKeys: this.#dependencies.attributeKeys,
    }).findUnseen(input);
  }

  validateLangWatchQLForRun(
    input: LangWatchQLValidationInput,
  ): Promise<LangWatchQLAcceptedStatement> {
    return this.#dependencies.langWatchQL.validateForRun(input);
  }

  async assertLangWatchQLTimeBoundOnSave(input: {
    projectId: string;
    projects?: readonly string[] | null | undefined;
    sql: string;
    protections?: LangWatchQLProtections;
  }): Promise<void> {
    const protections =
      input.protections ?? (await this.resolveProjectProtections({ projectId: input.projectId }));
    await this.#dependencies.langWatchQL.assertSavedTimeBound({
      projectId: input.projectId,
      projects: input.projects,
      sql: input.sql,
      protections,
    });
  }

  /** Where span_metrics' history starts, from trace's span_analytics replay (ADR-006). */
  async spanDataFloor(): Promise<LangWatchQLSpanDataFloor> {
    return this.#dependencies.traces.getSpanAnalyticsFloor();
  }

  /** Where LastUsedPromptVersionId is known from, from trace's managed prompt version replay. */
  async managedPromptVersionFloor(): Promise<LangWatchQLManagedPromptVersionFloor> {
    return this.#dependencies.traces.getManagedPromptVersionFloor();
  }

  /** The projects a card's editor may offer this member. */
  listReadableProjects(input: {
    projectId: string;
    userId: string;
  }): Promise<LangWatchQLReadableProject[]> {
    return this.#readableProjects.listFor(input);
  }

  /** A member's statement judged for the editor's markers; never executed. */
  diagnoseLangWatchQL(input: {
    projectId: string;
    userId: string;
    sql: string;
    parameters?: Readonly<Record<string, unknown>>;
    timeWindow?: LangWatchQLTimeWindow;
  }): Promise<LangWatchQLValidationResult> {
    return this.#validationReport.report(input);
  }

  /** The judged columns a hydration plan asks for, read off this catalogue. */
  describeLangWatchQLJudgements(input: {
    appFunctions: readonly LangWatchQLAppFunctionCall[];
  }): readonly LangWatchQLJudgementCall[] {
    return langWatchQLJudgementCalls(input.appFunctions);
  }

  /** The keys one execution of this plan may hydrate, the lowest cap winning. */
  langWatchQLKeyCapFor(input: { appFunctions: readonly LangWatchQLAppFunctionCall[] }): number {
    return lwqlHydrationKeyCap(input.appFunctions);
  }

  /** Whether a statement names an eval function; see {@link statementMightCallEvalFunction}. */
  mightJudgeLangWatchQL({ sql }: { sql: string }): boolean {
    return statementMightCallEvalFunction(sql);
  }

  /** Whether the Workbench is open to this project: rollout first, then a provisioned identity. */
  async workbenchAvailability(input: { projectId: string }): Promise<LangWatchQLAvailability> {
    if (!(await this.isWorkbenchEnabled({ projectId: input.projectId }))) {
      return { available: false, reason: "disabled" };
    }
    if (!this.isLangWatchQLAvailable()) {
      return { available: false, reason: "unprovisioned" };
    }
    return { available: true };
  }

  /** The legacy `POST /api/analytics` body, read and refused in that family's own sentences. */
  async answerLegacyTimeseries(
    input: Readonly<{ raw: string; projectId: string; authorization: Authorization }>,
  ): Promise<AnalyticsLegacyTimeseriesAnswer> {
    const reading = readLegacyTimeseriesBody(input.raw);
    if (!reading.accepted) return { status: 400, body: reading.refusal };

    const series = await this.getTimeseries(
      {
        ...reading.body,
        projectId: input.projectId,
        startDate: toEpochMs(reading.body.startDate),
        endDate: toEpochMs(reading.body.endDate),
      },
      { authorization: input.authorization },
    );
    return { status: 200, body: series };
  }

  /** Whether this project's rollout admits it to the Workbench at all. */
  isWorkbenchEnabled(input: { projectId: string }): Promise<boolean> {
    return lwqlEnabled({
      featureFlags: this.#dependencies.featureFlags,
      projectId: input.projectId,
      projects: this.#dependencies.projects,
    });
  }

  /** Whether this project's rollout admits it to the Dashboards area at all. */
  isDashboardsEnabled(input: { projectId: string }): Promise<boolean> {
    return dashboardsEnabled({
      featureFlags: this.#dependencies.featureFlags,
      projectId: input.projectId,
      projects: this.#dependencies.projects,
    });
  }

  /** What one signed-in member may see of a project's content and spend. */
  resolveProtections(input: {
    userId: string;
    projectId: string;
    authorization?: Authorization;
  }): Promise<LangWatchQLProtections> {
    return this.#protections.resolveMemberProtections({
      userId: input.userId,
      projectId: input.projectId,
      ...(input.authorization ? { authorization: input.authorization } : {}),
    });
  }

  /**
   * What an API key may see of a project's content and spend — the same
   * question {@link resolveProtections} answers for a signed-in member, asked
   * of the credential instead of a session.
   */
  resolveApiKeyProtections(input: {
    projectId: string;
    credential: RestCredentialPrincipal;
  }): Promise<LangWatchQLProtections> {
    return this.#protections.resolveApiKeyProtections({
      projectId: input.projectId,
      credential: input.credential,
    });
  }

  /**
   * The deep link back to the Workbench editor for a saved chart in this
   * project. A deployment that serves the Workbench but named no public
   * origin refuses by name.
   */
  savedWorkbenchChartPlatformUrl(input: { projectSlug: string }): string {
    if (this.#publicBaseUrl === undefined) {
      throw new Error(
        "The analytics workbench was asked for a platform link, but this deployment named no public base URL",
      );
    }

    return savedWorkbenchChartPlatformUrl_({
      publicBaseUrl: this.#publicBaseUrl,
      projectSlug: input.projectSlug,
    });
  }

  /**
   * What the PROJECT itself may read, with nobody asking — the protections a
   * worker judging that project's own rows runs under, where there is neither
   * a session nor a credential to resolve.
   */
  resolveProjectProtections(
    input: Readonly<{ projectId: string }>,
  ): Promise<LangWatchQLProtections> {
    return this.#protections.resolveProjectProtections({ projectId: input.projectId });
  }

  /** The project's own view without the tools gate, for a saved query's background run only. */
  resolveSavedBackgroundQueryProtections(
    input: Readonly<{ projectId: string }>,
  ): Promise<LangWatchQLProtections> {
    return this.#protections.resolveSavedBackgroundQueryProtections({ projectId: input.projectId });
  }

  /** What a statement whose text is LangWatch's own reads as, for a worker only. */
  resolveSystemStatementProtections(
    input: Readonly<{ projectId: string }>,
  ): Promise<LangWatchQLProtections> {
    return this.#protections.resolveSystemStatementProtections({ projectId: input.projectId });
  }

  /**
   * The restricted tenant identity a member's own statement runs as, read through the
   * same project peer the rollout gate reads — never a raw Prisma client in this App.
   * Refuses with `project_not_found` when the project no longer exists.
   */
  resolveRunCaller(input: {
    userId: string;
    projectId: string;
    authorization?: Authorization;
  }): Promise<LangWatchQLRunCaller> {
    return this.#protections.resolveRunCaller({
      userId: input.userId,
      projectId: input.projectId,
      ...(input.authorization ? { authorization: input.authorization } : {}),
    });
  }

  /**
   * The same restricted tenant identity, for a CREDENTIAL rather than a member. Stops at
   * the project because an API key's protections are already resolved as middleware context
   * by `resolveApiKeyProtections` — resolving them again here could only disagree.
   */
  async resolveApiKeyRunCaller(input: Readonly<{ projectId: string }>): Promise<LangWatchQLCaller> {
    const project = await this.#dependencies.projects.findById(input.projectId);
    if (!project) {
      throw new LangWatchQLProjectNotFoundError();
    }

    return { id: project.id, lwqlKey: project.lwqlKey };
  }

  /**
   * This must be implemented on the bound app so refusal returns the domain 403
   * instead of the feature-api proxy's “not callable” error.
   */
  assertDashboardWidgetsEnabled(input: { projectId: string }): Promise<void> {
    return this.#widgetAccess.assertEnabled(input);
  }
}
