/**
 * @see ../services/langwatch-ql-production-provisioning.service.ts — the pure composition
 * @see packages/clickhouse-migrations/migrations/00084_create_lwql_api_key_tenant_map.sql
 * @see specs/lwql/api.feature
 */

import { createHash } from "node:crypto";

import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import type { ClickHouseServerKind } from "@langwatch/clickhouse-client";
import {
  APP_READER_ENFORCING_NAMES,
  APP_READER_NAMES,
  APP_WRITER_NAMES,
  type AppWriterInput,
  type BusyWait,
  parseConnectionUrl,
  renderAppReaderDdl,
} from "@langwatch/clickhouse-migrations";
import { createLogger } from "@langwatch/observability";
import {
  clickhouseRoutesOf,
  MANAGED_SERVER_QUERY_SETTINGS,
  parseServerKinds,
} from "@langwatch/process-stores";
import { PROJECT_ID_PAGE_LIMIT, type ProjectApi } from "@langwatch/project-contract";
import { Task } from "@langwatch/task";

import { lwqlAppFunctionNames } from "../features/app-functions/rules/langwatch-ql-app-function-catalog.rules.ts";
import {
  APP_FUNCTION_KEEPER_STORE_PATH,
  canProvisionAppFunctions,
  readAppFunctionStoreProbe,
} from "../features/app-functions/rules/langwatch-ql-app-function-store.rules.ts";
import {
  LWQL_PROJECT_KEYS_VIEW,
  LWQL_SCOPED_READER_GROUP,
  LWQL_SCOPED_SCHEMA,
} from "../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  LangWatchQLCollectionBindingService,
  LWQL_RENDERED_NAMED_COLLECTION,
  type LwqlAccessModelMode,
  type LwqlCollectionProbe,
} from "../features/provisioning/services/langwatch-ql-collection-binding.service.ts";
import { LangWatchQLFilledJoinsService } from "../features/provisioning/services/langwatch-ql-filled-joins.service.ts";
import { LangWatchQLFinalReadProfileService } from "../features/provisioning/services/langwatch-ql-final-read-profile.service.ts";
import {
  LangWatchQLKeyMapStatementsService,
  type LwqlLocalKeyMapTable,
} from "../features/provisioning/services/langwatch-ql-key-map-statements.service.ts";
import { LangWatchQLManagedPostgresLoginService } from "../features/provisioning/services/langwatch-ql-managed-postgres-login.service.ts";
import {
  LangWatchQLPostgresGapsService,
  type LwqlPostgresGap,
} from "../features/provisioning/services/langwatch-ql-postgres-gaps.service.ts";
import {
  LangWatchQLProductionProvisioningService,
  LWQL_POSTGRES_READER_ROLE,
} from "../features/provisioning/services/langwatch-ql-production-provisioning.service.ts";
import type { LwqlReaderTerms } from "../features/provisioning/services/langwatch-ql-reader-model.service.ts";
import { LangWatchQLRemovalsGrantService } from "../features/provisioning/services/langwatch-ql-removals-grant.service.ts";
import {
  LangWatchQLSelfProvisioningService,
  type LwqlAppOwnedDrift,
  type LwqlSelfProvisionRequest,
  LwqlPrivateCollectionAbsentError,
} from "../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import { LwqlLocalKeyMapClickHouseRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-local-key-map.repository.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import type { LwqlProvisioningDatabase } from "../repositories/langwatch-ql-postgres.repository.ts";
import type {
  LangWatchQLProvisioningRepository,
  LwqlCollectionState,
  LwqlPostgresCredentials,
  ProvisioningFailureLevel,
  SkippedProvisioningStatement,
} from "../repositories/langwatch-ql-provisioning.repository.ts";
import { PrismaLangWatchQLPostgresRepository } from "../repositories/prisma/prisma.langwatch-ql-postgres.repository.ts";
import { collectionUnconfirmedError } from "../rules/langwatch-ql-collection-probe.rules.ts";
import {
  clickHouseErrorCodeFields,
  clickHouseErrorSummary,
  postgresErrorCodeFields,
  statementKind,
} from "../rules/langwatch-ql-config-store.rules.ts";
import {
  classifyLwqlSetupFailure,
  type LwqlSecretFamilyLookup,
  type LwqlSecretLookup,
  withChainedSecrets,
  withLwqlDefaultCredentials,
} from "../rules/lwql-default-credentials.rules.ts";
import {
  hiddenSystemTablesOf,
  LWQL_RENAMED_SYSTEM_TABLES_SQL,
} from "../rules/lwql-managed-server.rules.ts";
import { type LwqlKeyMapMode } from "../rules/lwql-private-key-map-mode.rules.ts";
import type { LangWatchQLNames } from "../services/langwatch-ql-access-model.service.ts";
import type { LangWatchQLFilledJoin } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLManagedReaderService } from "../services/langwatch-ql-managed-reader.service.ts";
import {
  LangWatchQLManagedServerGuardService,
  type ManagedServerStatements,
} from "../services/langwatch-ql-managed-server-guard.service.ts";
import { LangWatchQLSqlModeClusterGuardService } from "../services/langwatch-ql-sql-mode-cluster-guard.service.ts";
import {
  assertRenderedPrivateServer,
  LwqlPrivateReplicasUnreachableError,
  PRIVATE_BUSY_WAIT_MS,
  provisionLwqlPrivateTargets,
  readPushedKeyMapTable,
} from "./lwql-private-targets.task.ts";
import {
  lwqlProvisioningEndpointsOf,
  privateTargetInputsOf,
  sharedLwqlPlanOf,
} from "./lwql-provision-plan.task.ts";

const lwqlProvisioning = LangWatchQLProductionProvisioningService.create();
const clusterGuard = LangWatchQLSqlModeClusterGuardService.create();
const managedReader = LangWatchQLManagedReaderService.create();
const managedGuard = LangWatchQLManagedServerGuardService.create();
const managedPostgresLogin = LangWatchQLManagedPostgresLoginService.create();
const selfProvisioning = LangWatchQLSelfProvisioningService.create();
const keyMapStatements = LangWatchQLKeyMapStatementsService.create();
const removalsGrant = LangWatchQLRemovalsGrantService.create();
const filledJoins = LangWatchQLFilledJoinsService.create();
const finalReadProfile = LangWatchQLFinalReadProfileService.create();
const collectionBinding = LangWatchQLCollectionBindingService.create();
const postgresGaps = LangWatchQLPostgresGapsService.create();

/** One global key: the self-provision convergence is a singleton, not per tenant. */
const LWQL_SELF_PROVISION_LOCK_KEY = "lwql:self-provision";
/** Bounds one pod's wait plus run; a tail pod that times out finds the model converged. */
const LWQL_SELF_PROVISION_TXN_TIMEOUT_MS = 300_000;
const LWQL_SELF_PROVISION_TXN_MAX_WAIT_MS = 30_000;

const logger = createLogger("langwatch:task:lwql-provision");

/** The one project read the key-map backfill makes (PO-1). */
type LwqlProjectKeys = Pick<ProjectApi, "listLwqlKeys">;

/** Every project's LangWatchQL key, read from the project module a page at a time. */
async function allLwqlKeys({
  projects,
}: {
  projects: LwqlProjectKeys;
}): Promise<{ id: string; lwqlKey: string }[]> {
  const keys: { id: string; lwqlKey: string }[] = [];
  let after: string | undefined;
  do {
    const page = await projects.listLwqlKeys({ after, limit: PROJECT_ID_PAGE_LIMIT });
    keys.push(...page.projects);
    after = page.next ?? undefined;
  } while (after !== undefined);
  return keys;
}

async function withProvisioningRepository<T>({
  open,
  fn,
}: {
  open: () => LangWatchQLProvisioningRepository;
  fn: (repository: LangWatchQLProvisioningRepository) => Promise<T>;
}): Promise<T> {
  const repository = open();
  try {
    return await fn(repository);
  } finally {
    await repository.close();
  }
}

async function runPostgresStatements({
  database,
  statements,
}: {
  database: LwqlProvisioningDatabase;
  statements: string[];
}): Promise<void> {
  await PrismaLangWatchQLPostgresRepository.create(database).runStatements(statements);
}

/** Tenants read per round of the backfill: each read is one tenant-scoped query. */
const KEY_MAP_READ_BATCH = 20;

/** The key-map hashes already written for these projects, read one tenant at a time. */
async function existingKeyMapHashes({
  repository,
  table,
  projects,
}: {
  repository: LangWatchQLProvisioningRepository;
  table: string;
  projects: readonly { id: string }[];
}): Promise<Set<string>> {
  const hashes = new Set<string>();
  for (let start = 0; start < projects.length; start += KEY_MAP_READ_BATCH) {
    const batch = projects.slice(start, start + KEY_MAP_READ_BATCH);
    const found = await Promise.all(
      batch.map((project) => repository.findKeyMapHashes({ table, tenantId: project.id })),
    );
    for (const hash of found.flat()) hashes.add(hash);
  }
  return hashes;
}

/** What one fill of the key map found and wrote. */
export type LwqlProjectKeyFillReport = { inserted: number; blankKeys: number };

/** Inserts only the rows the key map lacks; a blank key is reported, never written. */
async function backfillKeyMap({
  repository,
  projectKeys,
  names,
  sourceDatabase,
  dryRun,
}: {
  repository: LangWatchQLProvisioningRepository;
  projectKeys: LwqlProjectKeys;
  names: LangWatchQLNames;
  sourceDatabase: string;
  dryRun: boolean;
}): Promise<LwqlProjectKeyFillReport> {
  const projects = await allLwqlKeys({ projects: projectKeys });
  const table = lwqlProvisioning.keyMapTableQualifiedName({ names, sourceDatabase });
  const existingHashes = await existingKeyMapHashes({ repository, table, projects });
  const plan = lwqlProvisioning.planKeyMapBackfill({ projects, existingHashes });
  if (plan.blankKeyProjectIds.length > 0) {
    logger.error(
      { count: plan.blankKeyProjectIds.length, projectIds: plan.blankKeyProjectIds },
      "lwql key-map backfill found projects with an empty lwqlKey — these projects cannot authenticate to LangWatchQL until their key is regenerated",
    );
  }
  const report = { inserted: plan.rowsToInsert.length, blankKeys: plan.blankKeyProjectIds.length };
  if (plan.rowsToInsert.length === 0 || dryRun) return report;
  await repository.insertKeyMapRows({ table, rows: plan.rowsToInsert });
  logger.info(report, "lwql key-map backfill: inserted missing rows");
  return report;
}

/** The `analytics:fill-lwql-project-keys` step's body: each project's missing key-map row. */
export function fillLwqlProjectKeys({
  openRepository,
  ...input
}: {
  openRepository: () => LangWatchQLProvisioningRepository;
  projectKeys: LwqlProjectKeys;
  names: LangWatchQLNames;
  sourceDatabase: string;
  dryRun: boolean;
}): Promise<LwqlProjectKeyFillReport> {
  return withProvisioningRepository({
    open: openRepository,
    fn: (repository) => backfillKeyMap({ repository, ...input }),
  });
}

/** The replicas and the Keeper store that decide whether a `CREATE FUNCTION` reaches every one. */
function readAppFunctionLayout(repository: LangWatchQLProvisioningRepository) {
  return readAppFunctionStoreProbe({ queryRows: (sql) => repository.queryRows(sql) });
}

async function appFunctionsProvisionable(
  repository: LangWatchQLProvisioningRepository,
): Promise<boolean> {
  try {
    const probe = await readAppFunctionLayout(repository);
    if (canProvisionAppFunctions(probe)) return true;
    logger.error(
      { maxTotalReplicas: probe.maxTotalReplicas },
      `lwql self-provisioning skipped the app functions: this ClickHouse has more than one replica and Keeper holds no SQL function store at ${APP_FUNCTION_KEEPER_STORE_PATH}, so a CREATE FUNCTION would reach one replica only. Set user_defined_zookeeper_path to ${APP_FUNCTION_KEEPER_STORE_PATH} in the server config of every replica and restart; LangWatchQL app functions stay refused until then`,
    );
    return false;
  } catch (error) {
    logger.error(
      { error: clickHouseErrorSummary(error) },
      "lwql self-provisioning could not read the replica layout from system.replicas or the function store from system.zookeeper; the app functions are left out until it can",
    );
    return false;
  }
}

/** Whether the reader holds the removals grant (ADR-217 §4); an unread grant counts as absent. */
async function traceRemovalsGrantedOn({
  repository,
  names,
  sourceDatabase,
}: {
  repository: LangWatchQLProvisioningRepository;
  names: LangWatchQLNames;
  sourceDatabase: string;
}): Promise<boolean> {
  try {
    return await repository.holdsSelectGrant(
      removalsGrant.traceRemovalsGrant({ names, sourceDatabase }),
    );
  } catch (error) {
    logger.warn(
      { error: clickHouseErrorSummary(error), ...clickHouseErrorCodeFields(error) },
      "lwql could not read the reader's trace_removals grant, so the views keep bodies that read no removals until a later pass",
    );
    return false;
  }
}

/** Whether the copy's mark is on this server; throws when unread, a missing copy included. */
function holdsFillMarkOn({
  repository,
  join,
  sourceDatabase,
}: {
  repository: LangWatchQLProvisioningRepository;
  join: LangWatchQLFilledJoin;
  sourceDatabase: string;
}): Promise<boolean> {
  return repository.holdsFillMark(filledJoins.markOf({ join, sourceDatabase }));
}

/** The filled copies marked on this server; an unread mark keeps its join on the old table. */
async function filledTablesOn({
  repository,
  sourceDatabase,
}: {
  repository: LangWatchQLProvisioningRepository;
  sourceDatabase: string;
}): Promise<ReadonlySet<string>> {
  const marked = new Set<string>();
  for (const join of filledJoins.filledJoins()) {
    try {
      if (await holdsFillMarkOn({ repository, join, sourceDatabase })) marked.add(join.table);
    } catch (error) {
      logger.warn(
        { error: clickHouseErrorSummary(error), table: join.table },
        "lwql could not read a filled copy's mark, so its join keeps reading the original table until a later pass",
      );
    }
  }
  return marked;
}

/** A sql-mode run writes the grant after its views: once it shows, rerun the removal readers. */
async function upgradeOnceGranted({
  repository,
  names,
  sourceDatabase,
  granted,
  rerun,
}: {
  repository: LangWatchQLProvisioningRepository;
  names: LangWatchQLNames;
  sourceDatabase: string;
  /** Whether the grant was held before the run. */
  granted: boolean;
  rerun: (reading: string[]) => Promise<SkippedProvisioningStatement[]>;
}): Promise<SkippedProvisioningStatement[]> {
  if (granted || !(await traceRemovalsGrantedOn({ repository, names, sourceDatabase }))) return [];
  return rerun(removalsGrant.removalReadingViews({ names, sourceDatabase }));
}

/**
 * The lock's transaction pins one connection for the whole run; with a pool of one the
 * convergence body can never borrow one, so refuse that up front.
 */
function assertPoolFitsSelfProvisionLock(connectionLimit: number | undefined): void {
  if (connectionLimit === 1) {
    throw new Error(
      "LWQL self-provision lock requires a connection pool of at least 2 (DATABASE_URL has connection_limit=1): the lock's transaction would pin the only connection and the convergence could never acquire one. Raise connection_limit to 2 or more.",
    );
  }
}

/**
 * Serialises the destructive convergence across pods booting together: a blocking,
 * transaction-scoped advisory lock gates entry and a waiting pod re-runs the idempotent
 * convergence. The body runs on other connections, so the lock session must not idle out.
 */
async function withSelfProvisionLock<T>({
  database,
  connectionLimit,
  fn,
}: {
  database: LwqlProvisioningDatabase;
  connectionLimit: number | undefined;
  fn: () => Promise<T>;
}): Promise<T> {
  assertPoolFitsSelfProvisionLock(connectionLimit);
  return PrismaLangWatchQLPostgresRepository.create(database).withAdvisoryLock({
    key: LWQL_SELF_PROVISION_LOCK_KEY,
    timeoutMs: LWQL_SELF_PROVISION_TXN_TIMEOUT_MS,
    maxWaitMs: LWQL_SELF_PROVISION_TXN_MAX_WAIT_MS,
    fn,
  });
}

/** Whether both reads succeeded; when one failed, which read and its error. */
type LwqlCollectionProbeResult =
  | { readonly shown: true }
  | { readonly shown: false; readonly read: string; readonly error: unknown };

async function probeCollection({
  repository,
  probe,
  cluster,
}: {
  repository: LangWatchQLProvisioningRepository;
  probe: LwqlCollectionProbe;
  cluster: string | undefined;
}): Promise<LwqlCollectionProbeResult> {
  const reads = {
    collection: () =>
      repository.probePostgresCollection({
        collection: probe.collection,
        relation: probe.relation,
        schema: probe.schema,
        cluster,
      }),
    appCredentials: () =>
      repository.probePostgresCredentials({
        credentials: probe.connection,
        relation: probe.relation,
        schema: probe.schema,
        cluster,
      }),
  };
  for (const [read, run] of Object.entries(reads)) {
    try {
      await run();
    } catch (error) {
      return { shown: false, read, error };
    }
  }
  return { shown: true };
}

/** Every collection the engine tables bind to must hold the app's values. */
async function probeCollections({
  repository,
  probes,
  cluster,
}: {
  repository: LangWatchQLProvisioningRepository;
  probes: readonly LwqlCollectionProbe[];
  cluster: string | undefined;
}): Promise<LwqlCollectionProbeResult> {
  for (const probe of probes) {
    const result = await probeCollection({ repository, probe, cluster });
    if (!result.shown) return result;
  }
  return { shown: true };
}

/** What the gate decided, and the present engine tables it left (with their views) as they are. */
interface LwqlEngineTableGate {
  readonly collectionLoaded: boolean;
  readonly only: readonly string[] | undefined;
  readonly left?: { readonly read: string; readonly error: unknown; readonly tables: number };
}

/**
 * Stamps the engine tables only once ClickHouse is shown to hold the app's collection values.
 * Unshown, a check leaves each present engine table on its pool and a deploy replaces them
 * unstamped, so a later check rebuilds them once the values load (#8858).
 */
async function gateEngineTables({
  repository,
  request,
  names,
  schema,
  mode,
  server,
  only,
  cluster,
}: {
  repository: LangWatchQLProvisioningRepository;
  request: Extract<LwqlSelfProvisionRequest, { complete: true }>;
  names: LangWatchQLNames;
  schema: string;
  mode: LwqlAccessModelMode;
  server: LwqlCollectionState;
  only: readonly string[] | undefined;
  /** `CLICKHOUSE_CLUSTER`: set, both reads must pass on every replica. */
  cluster: string | undefined;
}): Promise<LwqlEngineTableGate> {
  const engineTables = selfProvisioning.engineTablesIn({ only });
  if (engineTables.length === 0) return { collectionLoaded: false, only };
  const probes = collectionBinding.collectionProbes({
    names,
    postgres: { endpoint: request.endpoint, readerPassword: request.postgresReaderPassword },
    schema,
    mode,
    server,
    engineTables,
  });
  const result = await probeCollections({ repository, probes, cluster });
  if (result.shown) return { collectionLoaded: true, only };
  const { read, error } = result;
  logger.warn(
    { read, error: clickHouseErrorSummary(error), ...clickHouseErrorCodeFields(error) },
    "lwql could not show that ClickHouse holds the app's PostgreSQL credentials in the named collection, so no engine table is rebuilt on them yet; the next check retries",
  );
  if (only === undefined) return { collectionLoaded: false, only };
  const present = await repository.readInventory({
    database: names.database,
    relations: engineTables,
    functions: [],
  });
  const left = only.filter((name) => present.relations.includes(name));
  // A view replaced over a table left in place could select a column that table lacks.
  const held = new Set([
    ...left,
    ...selfProvisioning.viewsOverEngineTables({ engineTables: left }),
  ]);
  return {
    collectionLoaded: false,
    only: only.filter((name) => !held.has(name)),
    ...(left.length === 0 ? {} : { left: { read, error, tables: left.length } }),
  };
}

function isNamedCollectionKind(kind: string): boolean {
  return kind.endsWith("NAMED COLLECTION");
}

/** The position just past a batch's last named-collection statement; 0 when it has none. */
function afterNamedCollection(statements: readonly string[]): number {
  return statements.reduce(
    (split, statement, index) =>
      isNamedCollectionKind(statementKind(statement)) ? index + 1 : split,
    0,
  );
}

/** Inventory, app-function probe, SQL-mode guard, then the statements; the key map is a step's. */
async function convergeClickHouse({
  repository,
  source,
  request,
  names,
  schema,
  sourceDatabase,
  failureLevel,
  only,
}: {
  repository: LangWatchQLProvisioningRepository;
  source: Readonly<Record<string, string | undefined>>;
  request: Extract<LwqlSelfProvisionRequest, { complete: true }>;
  names: LangWatchQLNames;
  schema: string;
  sourceDatabase: string;
  failureLevel: ProvisioningFailureLevel;
  /** The drifted objects alone; absent, the whole ClickHouse half. */
  only: readonly string[] | undefined;
}): Promise<void> {
  const configStoreEntities = await repository.inventoryConfigStore({ names });
  const includeAppFunctions = await appFunctionsProvisionable(repository);
  const mode = selfProvisioning.accessModelMode({ source });
  if (mode === "sql") {
    await clusterGuard.assertSafe({ query: (sql) => repository.queryRows(sql), source });
  }
  // Both modes read it: sql mode never writes a collection a config file defines.
  const server = await repository.readCollectionState({
    database: names.database,
    candidates:
      mode === "rendered"
        ? collectionBinding.renderedCollectionCandidates({ names })
        : [collectionBinding.namedCollection({ names, mode })],
  });
  // Until the reader holds this grant, a view body reading the removals is refused (ADR-217 §4).
  const granted = await traceRemovalsGrantedOn({ repository, names, sourceDatabase });
  const filledTables = await filledTablesOn({ repository, sourceDatabase });
  const render = (
    { collectionLoaded, only: drifted }: LwqlEngineTableGate,
    traceRemovalsGranted = granted,
  ) =>
    selfProvisioning.clickHouseStatements({
      names,
      restrictedPassword: request.connection.password,
      sourceDatabase,
      postgres: { endpoint: request.endpoint, readerPassword: request.postgresReaderPassword },
      schema,
      includeAppFunctions,
      mode,
      server,
      collectionLoaded,
      traceRemovalsGranted,
      filledTables,
      ...(drifted === undefined ? {} : { only: drifted }),
    });
  const run = async (statements: readonly string[]) =>
    (await repository.runStatements({ configStoreEntities, failureLevel, statements })).skipped;
  const gateByProbe = () =>
    gateEngineTables({
      repository,
      request,
      names,
      schema,
      mode,
      server,
      only,
      cluster: source.CLICKHOUSE_CLUSTER || undefined,
    });
  let gate: LwqlEngineTableGate;
  let skipped: SkippedProvisioningStatement[];
  if (mode === "sql" && only === undefined) {
    // A sql-mode deploy rewrites the collection before its engine tables: they stamp unprobed only
    // once that ran. A check probes in either mode: it never rewrites the collection.
    const unprobed: LwqlEngineTableGate = { collectionLoaded: true, only };
    const statements = render(unprobed);
    const split = afterNamedCollection(statements);
    const head = await run(statements.slice(0, split));
    // No collection statement ran (a config file owns it), or one was skipped: probe first.
    const unwritten = split === 0 || head.some((s) => isNamedCollectionKind(s.kind));
    gate = unwritten ? await gateByProbe() : unprobed;
    skipped = [...head, ...(await run(render(gate).slice(split)))];
    const upgraded = await upgradeOnceGranted({
      repository,
      names,
      sourceDatabase,
      granted,
      rerun: (reading) => run(render({ ...gate, only: reading }, true)),
    });
    skipped.push(...upgraded);
  } else {
    gate = await gateByProbe();
    skipped = await run(render(gate));
  }
  // In rendered mode the server's config files hold the profile.
  if (mode === "sql") await finalReadProfile.keep({ repository, names });
  if (skipped.length > 0) {
    logger.warn(
      { skippedCount: skipped.length },
      "lwql provisioning yielded to config-store-owned entities and provisioned the rest",
    );
  }
  // Raised after the rest converged, so the check's alerting sees tables left on old credentials.
  if (gate.left) {
    const { read, error, tables } = gate.left;
    throw collectionUnconfirmedError({ read, engineTables: tables, cause: error });
  }
}

/** Everything one convergence needs, from the deploy task's environment or the worker's members. */
export interface LwqlConvergencePlan {
  readonly request: Extract<LwqlSelfProvisionRequest, { complete: true }>;
  readonly names: LangWatchQLNames;
  /** Resolved inside the never-throwing run: an unparsable database name must not crash boot. */
  readonly sourceDatabase: () => string;
  readonly schema: string;
  readonly connectionLimit?: number;
  /** A private server's organisation's key map mode; the shared server has none. */
  readonly keyMapMode?: LwqlKeyMapMode;
  /** A private server's kind; absent is self-run, and the shared server always is. */
  readonly serverKind?: ClickHouseServerKind;
  /** The PostgreSQL login to write on a managed server; absent keeps the one it holds. */
  readonly postgresLogin?: LwqlPostgresCredentials;
  /** The PostgreSQL role a private server's login must be a direct member of. */
  readonly postgresRole?: string;
  /** `LWQL_ACCESS_MODEL_MODE`, `LWQL_ACCESS_MODEL_SQL_SINGLE_NODE` and `CLICKHOUSE_CLUSTER`. */
  readonly settings: Readonly<Record<string, string | undefined>>;
  readonly openRepository: () => LangWatchQLProvisioningRepository;
}

/** The PostgreSQL failure as log fields: Prisma's code and the server's SQLSTATE, redacted. */
function postgresFailureFields({ error, secret }: { error: unknown; secret: string }) {
  return {
    ...postgresErrorCodeFields(error),
    error: selfProvisioning.redactSecrets({
      text: error instanceof Error ? error.message : String(error),
      secrets: [secret],
    }),
  };
}

/** At warn the check logs its own alert, so a text-only alert must not match this line too. */
const POSTGRES_FAILED_MESSAGES: Record<ProvisioningFailureLevel, string> = {
  error: "lwql provisioning failed creating PostgreSQL objects",
  warn: "lwql reconvergence statement failed",
};

/** A converge's PostgreSQL statements: the shared batch, then the scoped batch run apart. */
interface LwqlPostgresBatches {
  readonly shared: readonly string[];
  readonly scoped: readonly string[];
}

/**
 * Both start with the scoped-reader group's revokes. A deploy: every view and the reader role, then
 * the scoped schema, every copy and the group's guarded grants. A check: the absent views and the
 * gap grants, then only the copies it found absent or unscoped, and the guarded grants.
 */
function postgresStatements({
  plan,
  gaps,
}: {
  plan: LwqlConvergencePlan;
  gaps: readonly LwqlPostgresGap[] | undefined;
}): LwqlPostgresBatches {
  const schema = plan.schema;
  const readerRole = LWQL_POSTGRES_READER_ROLE;
  const revokeFirst = lwqlProvisioning.postgresScopedReaderRevokeFirstStatements({ schema });
  const scopedGrants = lwqlProvisioning.postgresScopedReaderGrantStatements({ schema });
  if (gaps === undefined) {
    return {
      shared: [
        ...revokeFirst,
        ...lwqlProvisioning.postgresApprovedViewStatements({ schema, readerRole }),
        // After the views: the reader role's grants name them.
        ...selfProvisioning.postgresReaderStatements({
          readerPassword: plan.request.postgresReaderPassword,
          schema,
        }),
      ],
      scoped: [
        ...lwqlProvisioning.postgresScopedViewStatements({ schema }),
        ...scopedGrants,
        // After the group's grants: a failure in the new view must not skip them.
        ...lwqlProvisioning.postgresProjectKeysStatements({ schema }),
      ],
    };
  }
  const shared = postgresGaps.sharedGaps({ gaps });
  const absent = shared.filter((gap) => gap.absent).map((gap) => gap.view);
  const views = (approvedViews: string[]) => selfProvisioning.postgresDatasets({ approvedViews });
  return {
    shared: [
      ...revokeFirst,
      ...lwqlProvisioning.postgresApprovedViewStatements({
        schema,
        readerRole,
        views: views(absent),
      }),
      ...lwqlProvisioning.postgresReaderGrantStatements({
        schema,
        role: readerRole,
        views: views(shared.map((gap) => gap.view)),
      }),
    ],
    scoped: [
      ...lwqlProvisioning.postgresScopedViewStatements({
        schema,
        views: views(postgresGaps.scopedCopiesToRebuild({ gaps })),
      }),
      ...scopedGrants,
      ...(postgresGaps.needsProjectKeys({ gaps })
        ? lwqlProvisioning.postgresProjectKeysStatements({ schema })
        : []),
    ],
  };
}

/**
 * Names what still keeps the scoped-reader group from its copies: an absent scoped schema, one
 * another installation owns, or copies it cannot select. Best-effort: a failed read logs only.
 */
async function warnScopedReaderGaps({
  database,
  schema,
}: {
  database: LwqlProvisioningDatabase;
  schema: string;
}): Promise<void> {
  try {
    const state = await PrismaLangWatchQLPostgresRepository.create(database).findScopedViewState({
      appSchema: schema,
      group: LWQL_SCOPED_READER_GROUP,
      views: [...selfProvisioning.approvedPostgresViews(), LWQL_PROJECT_KEYS_VIEW],
    });
    if (!state.groupExists) return;
    if (state.scopedSchema === "absent") {
      logger.warn(
        { scopedSchema: LWQL_SCOPED_SCHEMA },
        "the scoped-reader schema lwql_scoped is absent and the app role could not create it, so the scoped-reader group reads nothing: grant the app role CREATE on the database, or pre-create the schema as the upgrade runbook says",
      );
      return;
    }
    if (state.scopedSchema === "foreign") {
      logger.warn(
        { scopedSchema: LWQL_SCOPED_SCHEMA, appSchema: schema },
        "the scoped-reader schema lwql_scoped is not marked as this installation's, so no copy was written and the scoped-reader group was granted nothing: set its comment as the upgrade runbook says",
      );
      return;
    }
    const unreadable = state.copies
      .filter((copy) => !(copy.exists && copy.passesGuard && copy.granted))
      .map((copy) => copy.view);
    if (unreadable.length > 0) {
      logger.warn(
        { views: unreadable },
        "the scoped-reader group has no SELECT on these copies: they are absent or fail the scoped-view check",
      );
    }
  } catch (error) {
    logger.warn(
      { error: clickHouseErrorSummary(error), ...postgresErrorCodeFields(error) },
      "lwql could not read the scoped-reader group's grants",
    );
  }
}

/**
 * The scoped batch, after the shared one and apart from it: a failure logs at warn and never
 * fails the converge. The revokes already ran, so a copy left behind is ungranted (fail closed).
 */
async function convergeScopedCopies({
  database,
  plan,
  statements,
}: {
  database: LwqlProvisioningDatabase;
  plan: LwqlConvergencePlan;
  statements: readonly string[];
}): Promise<void> {
  try {
    await runPostgresStatements({ database, statements: [...statements] });
  } catch (error) {
    logger.warn(
      postgresFailureFields({ error, secret: plan.request.postgresReaderPassword }),
      "lwql could not write the scoped-reader copies; the shared views converged and the group keeps no grant on a copy that fails the scoped-view check",
    );
  }
  await warnScopedReaderGaps({ database, schema: plan.schema });
}

async function convergePostgres({
  database,
  plan,
  failureLevel,
  gaps,
}: {
  database: LwqlProvisioningDatabase;
  plan: LwqlConvergencePlan;
  failureLevel: ProvisioningFailureLevel;
  gaps: readonly LwqlPostgresGap[] | undefined;
}): Promise<unknown> {
  let scoped: readonly string[];
  try {
    const batches = postgresStatements({ plan, gaps });
    await runPostgresStatements({ database, statements: [...batches.shared] });
    scoped = batches.scoped;
  } catch (error) {
    logger[failureLevel](
      postgresFailureFields({ error, secret: plan.request.postgresReaderPassword }),
      POSTGRES_FAILED_MESSAGES[failureLevel],
    );
    return error;
  }
  await convergeScopedCopies({ database, plan, statements: scoped });
  return undefined;
}

/** Both halves under the lock; a PostgreSQL failure is raised only once ClickHouse has run. */
async function convergeLocked({
  database,
  plan,
  only,
  sourceDatabase,
}: {
  database: LwqlProvisioningDatabase;
  plan: LwqlConvergencePlan;
  only: LwqlAppOwnedDrift | undefined;
  sourceDatabase: string;
}): Promise<void> {
  const failureLevel: ProvisioningFailureLevel = only ? "warn" : "error";
  const gaps = only?.postgres === "unknown" ? [] : only?.postgres;
  const postgresFailure =
    gaps?.length === 0 ? undefined : await convergePostgres({ database, plan, failureLevel, gaps });
  if (!only || only.clickHouse.length > 0) {
    await withProvisioningRepository({
      open: plan.openRepository,
      fn: (repository) =>
        convergeClickHouse({
          repository,
          source: plan.settings,
          request: plan.request,
          names: plan.names,
          schema: plan.schema,
          sourceDatabase,
          failureLevel,
          only: only?.clickHouse,
        }),
    });
  }
  if (postgresFailure !== undefined) throw postgresFailure;
}

/**
 * Derived passwords mean the operator never asked for LangWatchQL, so a failure says why and
 * never fails the upgrade (analytics-lwql-default-credentials.feature).
 */
function warnDerivedSetupFailure({ error }: { error: unknown }): void {
  const summary = clickHouseErrorSummary(error);
  const failure = classifyLwqlSetupFailure({
    error,
    summary: `code ${summary.code ?? "none"}, ${summary.type}`,
  });
  logger.warn(
    { kind: failure.kind, store: failure.store, error: summary },
    `LangWatchQL could not provision its restricted identity: ${failure.reason}. Dashboards, the SQL workbench and Instant Evals stay unavailable until that is fixed, or until LWQL_CLICKHOUSE_PASSWORD and LWQL_POSTGRES_READER_PASSWORD are set with an identity provisioned as the self-hosting docs describe. Continuing.`,
  );
}

/**
 * Converges the whole model and never throws: a refusal is a loud log and a fail-closed endpoint
 * (ADR-159). `failOnError` rethrows so the upgrade run fails (Alex, 2026-10-09), except under
 * derived passwords, which only warn; `only`, the reconvergence check's drift, logs at warn.
 */
export async function convergeLwqlAccessModel(input: LwqlConvergenceInput): Promise<void> {
  await attemptLwqlConvergence(input);
}

export interface LwqlConvergenceInput {
  database: LwqlProvisioningDatabase;
  plan: LwqlConvergencePlan;
  failOnError?: boolean;
  /** The passwords came from the key pepper, not from the operator: a failure only warns. */
  isDerived?: boolean;
  only?: LwqlAppOwnedDrift;
}

/** {@link convergeLwqlAccessModel}, saying whether the model converged (false: it was logged). */
async function attemptLwqlConvergence({
  database,
  plan,
  failOnError = false,
  isDerived = false,
  only,
}: LwqlConvergenceInput): Promise<boolean> {
  const { names } = plan;
  try {
    const sourceDatabase = plan.sourceDatabase();
    logger.info(
      { database: names.database, sourceDatabase },
      "self-provisioning the full LangWatchQL model — access model, PostgreSQL bridge, views",
    );
    await withSelfProvisionLock({
      database,
      connectionLimit: plan.connectionLimit,
      fn: () => convergeLocked({ database, plan, only, sourceDatabase }),
    });
    logger.info("LangWatchQL self-provisioning complete");
    return true;
  } catch (error) {
    if (isDerived) {
      warnDerivedSetupFailure({ error });
      return false;
    }
    if (only) {
      logger.warn(
        { error: clickHouseErrorSummary(error) },
        "lwql self-provisioning failed; the reconvergence check retries in 5 minutes",
      );
    } else {
      logger.error(
        { error: clickHouseErrorSummary(error) },
        "lwql self-provisioning failed — continuing boot; LangWatchQL queries stay refused (fail-closed) until a later deploy converges",
      );
    }
    if (failOnError) throw error;
    return false;
  }
}

/** A PostgreSQL that cannot be read is `unknown`: never mistaken for a gap or for converged. */
async function readPostgresGaps({
  database,
  schema,
}: {
  database: LwqlProvisioningDatabase;
  schema: string;
}): Promise<LwqlAppOwnedDrift["postgres"]> {
  try {
    const repository = PrismaLangWatchQLPostgresRepository.create(database);
    const views = selfProvisioning.approvedPostgresViews();
    const found = await repository.findApprovedViews({
      schema,
      role: LWQL_POSTGRES_READER_ROLE,
      views,
    });
    const scoped = await repository.findScopedViewState({
      appSchema: schema,
      group: LWQL_SCOPED_READER_GROUP,
      views: [...views, LWQL_PROJECT_KEYS_VIEW],
    });
    return postgresGaps.findGaps({ found, scoped });
  } catch (error) {
    logger.warn(
      { error: clickHouseErrorSummary(error), ...postgresErrorCodeFields(error) },
      "lwql reconvergence check could not read the PostgreSQL catalog; it checks again in 5 minutes",
    );
    return "unknown";
  }
}

/** App functions are expected only where a `CREATE FUNCTION` reaches every replica. */
async function expectedAppFunctions({
  repository,
  held,
}: {
  repository: LangWatchQLProvisioningRepository;
  held: readonly string[];
}): Promise<readonly string[]> {
  const declared = lwqlAppFunctionNames();
  if (declared.every((name) => held.includes(name))) return declared;
  return canProvisionAppFunctions(await readAppFunctionLayout(repository)) ? declared : [];
}

/** The views that disagree with the reader's removals grant, to replace. Throws when unread. */
async function removalDriftOn({
  repository,
  names,
  present,
}: {
  repository: LangWatchQLProvisioningRepository;
  names: LangWatchQLNames;
  present: readonly string[];
}): Promise<string[]> {
  // The LangWatchQL views live in the application's own database (ADR-159).
  const sourceDatabase = names.database;
  const reading = removalsGrant.removalReadingViews({ names, sourceDatabase });
  const grant = removalsGrant.traceRemovalsGrant({ names, sourceDatabase });
  const granted = await repository.holdsSelectGrant(grant);
  const naming = await repository.findViewsNaming({
    database: names.database,
    views: reading,
    relation: grant.table,
  });
  return removalsGrant.removalDrift({ granted, reading, present, naming });
}

/**
 * The views on the wrong side of each filled copy's mark, to replace. A mark it cannot read
 * leaves that copy's views as they are, whichever body they have.
 */
async function filledDriftOn({
  repository,
  names,
  present,
}: {
  repository: LangWatchQLProvisioningRepository;
  names: LangWatchQLNames;
  present: readonly string[];
}): Promise<string[]> {
  // The LangWatchQL views live in the application's own database (ADR-159).
  const sourceDatabase = names.database;
  const drifted: string[] = [];
  for (const join of filledJoins.filledJoins()) {
    let marked: boolean;
    try {
      marked = await holdsFillMarkOn({ repository, join, sourceDatabase });
    } catch (error) {
      logger.warn(
        { error: clickHouseErrorSummary(error), table: join.table },
        "lwql reconvergence check could not read a filled copy's mark; it checks again in 5 minutes",
      );
      continue;
    }
    const reading = filledJoins.readingViews({ names, sourceDatabase, table: join.table });
    const naming = await repository.findViewsNaming({
      database: names.database,
      views: reading,
      relation: join.table,
    });
    drifted.push(...filledJoins.filledDrift({ marked, reading, present, naming }));
  }
  return drifted;
}

/**
 * Which app-owned objects are absent, from catalog reads only. An engine table not stamped with the
 * current credentials counts as absent, and so does a view lacking a catalog column (an extra
 * column is never drift). Throws when ClickHouse is unreadable.
 */
export async function findLwqlAppOwnedDrift({
  database,
  plan,
}: {
  database: LwqlProvisioningDatabase;
  plan: Pick<LwqlConvergencePlan, "request" | "names" | "schema" | "openRepository">;
}): Promise<LwqlAppOwnedDrift> {
  const { names, request } = plan;
  const relations = selfProvisioning.appOwnedRelations({ names });
  const credentialFingerprint = collectionBinding.credentialFingerprint({
    postgres: { endpoint: request.endpoint, readerPassword: request.postgresReaderPassword },
    schema: plan.schema,
  });
  const clickHouse = await withProvisioningRepository({
    open: plan.openRepository,
    fn: async (repository) => {
      const found = await repository.readInventory({
        database: names.database,
        relations,
        functions: lwqlAppFunctionNames(),
      });
      const functions = await expectedAppFunctions({ repository, held: found.functions });
      const drift = selfProvisioning.findDrift({
        names,
        relations,
        functions,
        found,
        credentialFingerprint,
      });
      const removals = await removalDriftOn({ repository, names, present: found.relations });
      const filled = await filledDriftOn({ repository, names, present: found.relations });
      const objects = [...new Set([...drift.objects, ...removals, ...filled])];
      return { ...drift, objects };
    },
  });
  const postgres = await readPostgresGaps({ database, schema: plan.schema });
  return { clickHouse: clickHouse.objects, postgres, isKeyMapMissing: clickHouse.isKeyMapMissing };
}

/** The stores' route families: the system's, the reader's and the writer's. */
const SYSTEM_ROUTE_PREFIX = "CLICKHOUSE_URL__";
const READER_ROUTE_PREFIX = "CLICKHOUSE_READER_URL__";
const WRITER_ROUTE_PREFIX = "CLICKHOUSE_WRITER_URL__";
/** The enforce switch (ADR-272 Rollout 4): the shared server's, and each route's by its suffix. */
const TENANCY_ENFORCE_VARIABLE = "CLICKHOUSE_TENANCY_ENFORCE";
const TENANCY_ENFORCE_ROUTE_PREFIX = `${TENANCY_ENFORCE_VARIABLE}__`;
export const SHARED_APP_READER_TARGET = "shared";

/** The app identities a config store may already define, for the statements to yield to. */
const APP_READER_IDENTITY_NAMES = [
  APP_READER_NAMES,
  APP_READER_ENFORCING_NAMES,
  APP_WRITER_NAMES,
].map((names) => ({ restrictedUser: names.user, settingsProfile: names.settingsProfile }));

/** One server the app reader is provisioned on (ADR-272 Decided 6). */
export interface AppReaderTarget {
  /** `shared`, or the organization a private route serves. */
  readonly target: string;
  readonly adminUrl: string;
  readonly readerPassword: string;
  /** The shadow sampler's reader: the shared server only. */
  readonly enforcingPassword?: string;
  /** The api's insert-only writer (ADR-272 Decided 12), provisioned beside the reader. */
  readonly writerPassword?: string;
  /** Its enforce switch; off keeps the reader in shadow (ADR-272 Decided 4). */
  readonly enforce: boolean;
  /** The shared server follows `LWQL_ACCESS_MODEL_MODE`; a private route is always `sql`. */
  readonly mode: LwqlAccessModelMode;
}

/** Why a server is left out, so the log says what really happens there. */
type UnprovisionedReason =
  | "reader-missing"
  | "writer-missing"
  | "switch-unreadable"
  | "conflict"
  | "managed-server";

interface UnprovisionedAppReader {
  readonly target: string;
  readonly variable: string;
  readonly reason: UnprovisionedReason;
}

export interface AppReaderWalk {
  readonly targets: readonly AppReaderTarget[];
  /** A server the walk cannot provision, by the variable that would let it. */
  readonly unprovisioned: readonly UnprovisionedAppReader[];
}

interface AppReaderCandidate {
  readonly target: AppReaderTarget;
  readonly variable: string;
  /** The admin URL's variable, which names the server and the database. */
  readonly serverVariable: string;
  readonly enforceVariable: string;
  readonly writerVariable: string;
}

type TenancySwitch = "enforce" | "shadow" | "unreadable";

/** `true` or `1` enforces; `false`, `0` or unset keeps shadow; anything else is unreadable. */
function tenancySwitchOf(value: string | undefined): TenancySwitch {
  const normalised = (value ?? "").trim().toLowerCase();
  if (normalised === "true" || normalised === "1") return "enforce";
  if (normalised === "" || normalised === "false" || normalised === "0") return "shadow";
  return "unreadable";
}

/** The organization a route variable names: the suffix after its last `__`, as the router reads. */
function routeOrganizationOf({ prefix, variable }: { prefix: string; variable: string }): string {
  const suffix = variable.slice(prefix.length);
  const separator = suffix.lastIndexOf("__");
  return separator >= 0 ? suffix.slice(separator + 2) : suffix;
}

/** Each route's `CLICKHOUSE_TENANCY_ENFORCE__<label>__<orgId>`: the enforced and the unreadable. */
function routeEnforceOf({ source }: { source: Readonly<Record<string, string | undefined>> }): {
  enforced: ReadonlySet<string>;
  unreadable: ReadonlyMap<string, string>;
} {
  const enforced = new Set<string>();
  const unreadable = new Map<string, string>();
  for (const [variable, value] of Object.entries(source)) {
    if (!variable.startsWith(TENANCY_ENFORCE_ROUTE_PREFIX)) continue;
    const organizationId = routeOrganizationOf({ prefix: TENANCY_ENFORCE_ROUTE_PREFIX, variable });
    const tenancySwitch = tenancySwitchOf(value);
    if (tenancySwitch === "unreadable") unreadable.set(organizationId, variable);
    else if (tenancySwitch === "enforce") enforced.add(organizationId);
  }
  return { enforced, unreadable };
}

function passwordOf(url: string | undefined): string {
  try {
    return url ? decodeURIComponent(new URL(url).password) : "";
  } catch {
    return "";
  }
}

/** One family's routes by organization, parsed by the stores' own parser under its prefix. */
function routesOf({
  source,
  prefix,
}: {
  source: Readonly<Record<string, string | undefined>>;
  prefix: string;
}): ReadonlyMap<string, { readonly url: string; readonly label?: string }> {
  const family = new Map(
    Object.entries(source).flatMap(([name, value]): [string, string][] =>
      name.startsWith(prefix) && value
        ? [[`${SYSTEM_ROUTE_PREFIX}${name.slice(prefix.length)}`, value]]
        : [],
    ),
  );
  return new Map(clickhouseRoutesOf(family).map((route) => [route.organizationId, route]));
}

function variableOf({
  prefix,
  organizationId,
  label,
}: {
  prefix: string;
  organizationId: string;
  label: string | undefined;
}): string {
  return `${prefix}${label ?? "<label>"}__${organizationId}`;
}

/** The writer's password where a writer variable is set; one set but unreadable is named. */
function writerOf({
  url,
  variable,
  target,
}: {
  url: string | undefined;
  variable: string;
  target: string;
}): { writerPassword?: string; unprovisioned: UnprovisionedAppReader[] } {
  if (!url) return { unprovisioned: [] };
  const writerPassword = passwordOf(url);
  return writerPassword
    ? { writerPassword, unprovisioned: [] }
    : { unprovisioned: [{ target, variable, reason: "writer-missing" }] };
}

function sharedReader({ source }: { source: Readonly<Record<string, string | undefined>> }): {
  candidates: AppReaderCandidate[];
  unprovisioned: UnprovisionedAppReader[];
} {
  if (!source.CLICKHOUSE_READER_URL) {
    // The writer is provisioned beside the reader, never alone (ADR-272 Decided 12, 14).
    const unprovisioned = source.CLICKHOUSE_WRITER_URL
      ? [
          {
            target: SHARED_APP_READER_TARGET,
            variable: "CLICKHOUSE_READER_URL",
            reason: "reader-missing" as const,
          },
        ]
      : [];
    return { candidates: [], unprovisioned };
  }
  const readerPassword = passwordOf(source.CLICKHOUSE_READER_URL);
  if (!source.CLICKHOUSE_URL || !readerPassword) {
    const variable = source.CLICKHOUSE_URL ? "CLICKHOUSE_READER_URL" : "CLICKHOUSE_URL";
    return {
      candidates: [],
      unprovisioned: [{ target: SHARED_APP_READER_TARGET, variable, reason: "reader-missing" }],
    };
  }
  const tenancySwitch = tenancySwitchOf(source[TENANCY_ENFORCE_VARIABLE]);
  if (tenancySwitch === "unreadable") {
    return {
      candidates: [],
      unprovisioned: [
        {
          target: SHARED_APP_READER_TARGET,
          variable: TENANCY_ENFORCE_VARIABLE,
          reason: "switch-unreadable",
        },
      ],
    };
  }
  const enforcingPassword = passwordOf(source.CLICKHOUSE_ENFORCING_READER_URL);
  const writerVariable = "CLICKHOUSE_WRITER_URL";
  const writer = writerOf({
    url: source.CLICKHOUSE_WRITER_URL,
    variable: writerVariable,
    target: SHARED_APP_READER_TARGET,
  });
  const target: AppReaderTarget = {
    target: SHARED_APP_READER_TARGET,
    adminUrl: source.CLICKHOUSE_URL,
    readerPassword,
    ...(enforcingPassword ? { enforcingPassword } : {}),
    ...(writer.writerPassword ? { writerPassword: writer.writerPassword } : {}),
    enforce: tenancySwitch === "enforce",
    // As the LangWatchQL converge resolves it: a derived install provisions in sql mode.
    mode: selfProvisioning.accessModelMode({ source: withLwqlDefaultCredentials(source) }),
  };
  const variable = "CLICKHOUSE_READER_URL";
  return {
    candidates: [
      {
        target,
        variable,
        serverVariable: "CLICKHOUSE_URL",
        enforceVariable: TENANCY_ENFORCE_VARIABLE,
        writerVariable,
      },
    ],
    unprovisioned: writer.unprovisioned,
  };
}

/** Why a routed server gets no reader; empty where it gets one. */
function leftOutOf({
  organizationId,
  variable,
  readerPassword,
  enforce,
  kinds,
}: {
  organizationId: string;
  variable: string;
  readerPassword: string;
  enforce: ReturnType<typeof routeEnforceOf>;
  kinds: ReturnType<typeof parseServerKinds>;
}): UnprovisionedAppReader[] {
  const target = organizationId;
  if (kinds.refused.has(organizationId) || kinds.kinds.get(organizationId) === "managed") {
    return [{ target, variable, reason: "managed-server" }];
  }
  if (!readerPassword) return [{ target, variable, reason: "reader-missing" }];
  const unreadable = enforce.unreadable.get(organizationId);
  return unreadable === undefined
    ? []
    : [{ target, variable: unreadable, reason: "switch-unreadable" }];
}

function routedReaders({
  system,
  reader,
  writer,
  writerHeld,
  enforce,
  kinds,
}: {
  system: ReturnType<typeof routesOf>;
  reader: ReturnType<typeof routesOf>;
  writer: ReturnType<typeof routesOf>;
  /** A writer variable is set, so every routed server needs the writer too. */
  writerHeld: boolean;
  enforce: ReturnType<typeof routeEnforceOf>;
  kinds: ReturnType<typeof parseServerKinds>;
}): { candidates: AppReaderCandidate[]; unprovisioned: UnprovisionedAppReader[] } {
  const candidates: AppReaderCandidate[] = [];
  const unprovisioned: UnprovisionedAppReader[] = [];
  for (const [organizationId, { url, label }] of system) {
    const variable = variableOf({ prefix: READER_ROUTE_PREFIX, organizationId, label });
    const readerPassword = passwordOf(reader.get(organizationId)?.url);
    const leftOut = leftOutOf({ organizationId, variable, readerPassword, enforce, kinds });
    if (leftOut.length > 0) {
      unprovisioned.push(...leftOut);
      continue;
    }
    const writerVariable = variableOf({ prefix: WRITER_ROUTE_PREFIX, organizationId, label });
    const writerPassword = passwordOf(writer.get(organizationId)?.url);
    if (writerHeld && !writerPassword) {
      unprovisioned.push({
        target: organizationId,
        variable: writerVariable,
        reason: "writer-missing",
      });
    }
    const target: AppReaderTarget = {
      target: organizationId,
      adminUrl: url,
      readerPassword,
      ...(writerPassword ? { writerPassword } : {}),
      enforce: enforce.enforced.has(organizationId),
      mode: "sql",
    };
    const enforceVariable = variableOf({
      prefix: TENANCY_ENFORCE_ROUTE_PREFIX,
      organizationId,
      label,
    });
    const serverVariable = variableOf({ prefix: SYSTEM_ROUTE_PREFIX, organizationId, label });
    candidates.push({ target, variable, serverVariable, enforceVariable, writerVariable });
  }
  for (const [organizationId, { label }] of new Map([...writer, ...reader])) {
    if (system.has(organizationId)) continue;
    const variable = variableOf({ prefix: SYSTEM_ROUTE_PREFIX, organizationId, label });
    unprovisioned.push({ target: organizationId, variable, reason: "reader-missing" });
  }
  return { candidates, unprovisioned };
}

/** The server an admin URL reaches (protocol, host and port) and the database it names. */
function serverOf(adminUrl: string): { server: string; database: string } {
  try {
    const url = new URL(adminUrl);
    return { server: `${url.protocol}//${url.host}`, database: url.pathname.replace(/^\//, "") };
  } catch {
    return { server: adminUrl, database: "" };
  }
}

/** The variables on which a second route differs from the one holding its server's reader. */
function differingVariables({
  held,
  candidate,
}: {
  held: AppReaderTarget;
  candidate: AppReaderCandidate;
}): string[] {
  const { target } = candidate;
  return [
    [
      serverOf(held.adminUrl).database !== serverOf(target.adminUrl).database,
      candidate.serverVariable,
    ] as const,
    [held.readerPassword !== target.readerPassword, candidate.variable] as const,
    [held.enforce !== target.enforce, candidate.enforceVariable] as const,
    [held.writerPassword !== target.writerPassword, candidate.writerVariable] as const,
  ].flatMap(([differs, variable]) => (differs ? [variable] : []));
}

/**
 * One server holds one reader and one profile, and its grant replaces every earlier one: a
 * second database, password or switch on that server would take the first one's away.
 */
function onePerServer(candidates: readonly AppReaderCandidate[]): AppReaderWalk {
  const targets: AppReaderTarget[] = [];
  const unprovisioned: UnprovisionedAppReader[] = [];
  for (const candidate of candidates) {
    const { server } = serverOf(candidate.target.adminUrl);
    const held = targets.find((other) => serverOf(other.adminUrl).server === server);
    if (!held) {
      targets.push(candidate.target);
      continue;
    }
    const [variable] = differingVariables({ held, candidate });
    if (variable !== undefined) {
      unprovisioned.push({ target: candidate.target.target, variable, reason: "conflict" });
    }
  }
  return { targets, unprovisioned };
}

/**
 * Every server the router knows, as goose walks them: the shared one and each private route,
 * once per server, the writer beside each reader. A process holding neither a reader nor a
 * writer walks none, so its upgrade is unchanged.
 */
export function planAppReaderWalk({
  source,
}: {
  source: Readonly<Record<string, string | undefined>>;
}): AppReaderWalk {
  const reader = routesOf({ source, prefix: READER_ROUTE_PREFIX });
  const writer = routesOf({ source, prefix: WRITER_ROUTE_PREFIX });
  const writerHeld = Boolean(source.CLICKHOUSE_WRITER_URL) || writer.size > 0;
  if (!source.CLICKHOUSE_READER_URL && reader.size === 0 && !writerHeld) {
    return { targets: [], unprovisioned: [] };
  }
  const shared = sharedReader({ source });
  const routed = routedReaders({
    system: routesOf({ source, prefix: SYSTEM_ROUTE_PREFIX }),
    reader,
    writer,
    writerHeld,
    enforce: routeEnforceOf({ source }),
    kinds: parseServerKinds(source),
  });
  const walk = onePerServer([...shared.candidates, ...routed.candidates]);
  return {
    targets: walk.targets,
    unprovisioned: [...shared.unprovisioned, ...routed.unprovisioned, ...walk.unprovisioned],
  };
}

function sha256Hex(password: string): string {
  return createHash("sha256").update(password).digest("hex");
}

/** The definition service's reader input for one target: the hashes and the enforce switch. */
export function appReaderInputOf(target: AppReaderTarget): {
  passwordSha256Hex: string;
  enforce: boolean;
  enforcing?: { passwordSha256Hex: string };
} {
  return {
    passwordSha256Hex: sha256Hex(target.readerPassword),
    enforce: target.enforce,
    ...(target.enforcingPassword
      ? { enforcing: { passwordSha256Hex: sha256Hex(target.enforcingPassword) } }
      : {}),
  };
}

/** The definition service's writer input for one target: its hash, where it holds a writer. */
export function appWriterInputOf(target: AppReaderTarget): { appWriter?: AppWriterInput } {
  return target.writerPassword
    ? { appWriter: { passwordSha256Hex: sha256Hex(target.writerPassword) } }
    : {};
}

/** Opens one server's admin connection, with how long its statements wait for a query slot. */
type OpenAppReaderServer = (url: string, busy: BusyWait) => LangWatchQLProvisioningRepository;

/** The reader's DDL on one server, in shadow unless its switch is on (ADR-272 Decided 4). */
async function convergeAppReaderTarget({
  target,
  source,
  open,
}: {
  target: AppReaderTarget;
  source: Readonly<Record<string, string | undefined>>;
  open: OpenAppReaderServer;
}): Promise<void> {
  if (target.mode === "rendered") {
    logger.info({ target: target.target }, "app reader is delivered by the rendered access config");
    return;
  }
  const shared = target.target === SHARED_APP_READER_TARGET;
  const { database: sourceDatabase } = parseConnectionUrl({
    connectionUrl: target.adminUrl,
    clusterName: shared ? source.CLICKHOUSE_CLUSTER : undefined,
  });
  const statements = renderAppReaderDdl({
    sourceDatabase,
    appReader: appReaderInputOf(target),
    ...appWriterInputOf(target),
  });
  await withProvisioningRepository({
    open: () => open(target.adminUrl, shared ? {} : { busyWaitMs: PRIVATE_BUSY_WAIT_MS }),
    fn: async (repository) => {
      // The single-node bypass is the shared server's; a private route is judged by its topology.
      await clusterGuard.assertSafe({
        query: (sql) => repository.queryRows(sql),
        source: shared ? { ...source } : {},
      });
      const configStoreEntities = (
        await Promise.all(
          APP_READER_IDENTITY_NAMES.map((names) => repository.inventoryConfigStore({ names })),
        )
      ).flat();
      await repository.runStatements({ configStoreEntities, failureLevel: "error", statements });
    },
  });
  logger.info(
    {
      target: target.target,
      sourceDatabase,
      enforce: target.enforce,
      writer: target.writerPassword !== undefined,
    },
    target.enforce ? "app reader provisioned, enforcing" : "app reader provisioned in shadow",
  );
}

const UNPROVISIONED_MESSAGES: Record<Exclude<UnprovisionedReason, "switch-unreadable">, string> = {
  "reader-missing":
    "app reader not provisioned on this server; its reader reads are refused by name until the variable is set and the upgrade runs again",
  "writer-missing":
    "app writer not provisioned on this server; its reader is provisioned and reads work, but the api's inserts there are refused by name until the variable is set and the upgrade runs again",
  "managed-server":
    "app reader not provisioned: this organisation's ClickHouse is a managed server, or its CLICKHOUSE_SERVER_KIND is unreadable, and the app reader is not supported there; its reader reads are refused by name for as long as the shared server has a reader",
  conflict:
    "app reader on this server already belongs to another route, which differs in the named variable; this route is not provisioned, so its reader reads fail or follow the other route's reader until the variable matches",
};

function logUnprovisioned(entry: UnprovisionedAppReader): void {
  if (entry.reason === "switch-unreadable") {
    logger.error(
      entry,
      "enforce switch is neither true nor false; nothing is provisioned on this server, a reader provisioned earlier keeps its old switch, and the upgrade fails until the variable is fixed",
    );
    return;
  }
  logger.warn(entry, UNPROVISIONED_MESSAGES[entry.reason]);
}

/**
 * Provisions the app reader on every server the walk finds and never throws; returns the servers
 * it failed on, an unreadable enforce switch included. A server it cannot reach by configuration
 * is named with the variable to set and why (clickhouse-identities.ts refuses by the same name).
 */
export async function convergeAppReaders({
  source,
  open = (url, busy) => ClickHouseLangWatchQLProvisioningRepository.open({ url, busy }),
}: {
  source: Readonly<Record<string, string | undefined>>;
  open?: OpenAppReaderServer;
}): Promise<readonly string[]> {
  const walk = planAppReaderWalk({ source });
  const failed: string[] = [];
  for (const { target, variable, reason } of walk.unprovisioned) {
    if (reason === "switch-unreadable") failed.push(target);
    logUnprovisioned({ target, variable, reason });
  }
  for (const target of walk.targets) {
    try {
      await convergeAppReaderTarget({ target, source, open });
    } catch (error) {
      failed.push(target.target);
      logger.error(
        { target: target.target, error: clickHouseErrorSummary(error) },
        "app reader provisioning failed on this server; its reader reads fail closed until a later upgrade converges",
      );
    }
  }
  return failed;
}

/** The app reader on every server, then LangWatchQL; a reader failure fails the upgrade too. */
async function runLwqlProvisioningTask({
  database,
  source: environment,
  lookup,
  lookupFamily,
  failOnError,
}: {
  database: LwqlProvisioningDatabase;
  failOnError: boolean;
  /** The environment the launching process was configured with. */
  source: Record<string, string | undefined>;
  lookup: LwqlSecretLookup | undefined;
  lookupFamily: LwqlSecretFamilyLookup | undefined;
}): Promise<void> {
  const chained = await withChainedSecrets({ environment, lookup, lookupFamily });
  const readersFailed = await convergeAppReaders({ source: chained });
  await runLangWatchQLProvisioning({ database, source: chained, failOnError });
  if (failOnError && readersFailed.length > 0) {
    throw new Error(`app reader provisioning failed on: ${readersFailed.join(", ")}`);
  }
}

async function runLangWatchQLProvisioning({
  database,
  source: chained,
  failOnError,
}: {
  database: LwqlProvisioningDatabase;
  failOnError: boolean;
  /** The launching environment with the runner's secrets chained in. */
  source: Record<string, string | undefined>;
}): Promise<void> {
  const shared = sharedLwqlPlanOf({ source: chained });
  if (shared.kind === "off") {
    logger.info("LWQL not configured, skipping");
    return;
  }
  if (shared.kind === "incomplete") {
    logger.warn(
      { missing: shared.missing },
      "LangWatchQL is partially configured — skipping provisioning this boot; queries stay refused (fail-closed) until the configuration is complete",
    );
    return;
  }

  const { plan, isDerived, source } = shared;
  const isConverged = await attemptLwqlConvergence({ database, failOnError, isDerived, plan });
  if (!isConverged) {
    logger.warn("LangWatchQL private provisioning skipped: the shared converge did not complete");
    return;
  }
  await provisionLwqlPrivateTargets({
    endpoints: lwqlProvisioningEndpointsOf({ source }),
    ...privateTargetInputsOf({ source, plan }),
    converge: (privatePlan) => convergeLwqlPrivateClickHouse({ database, plan: privatePlan }),
  });
}

/**
 * One private server's ClickHouse half, after the shared converge and under its lock, so two
 * replicas never interleave; no PostgreSQL work. In postgres mode a self-run server's config
 * holds the login and a managed one's is written here; a server without it stays refused.
 */
export async function convergeLwqlPrivateClickHouse({
  database,
  plan,
}: {
  database: LwqlProvisioningDatabase;
  plan: LwqlConvergencePlan;
}): Promise<void> {
  await withSelfProvisionLock({
    database,
    connectionLimit: plan.connectionLimit,
    fn: () =>
      withProvisioningRepository({
        open: plan.openRepository,
        fn: (repository) => convergeLwqlPrivateRepository({ repository, plan }),
      }),
  });
}

/**
 * The cluster through which one read reaches every replica; undefined on a server of one.
 * Refuses a server that reports more replicas than its widest cluster reaches.
 */
async function clusterOfEveryReplica({
  repository,
}: {
  repository: LangWatchQLProvisioningRepository;
}): Promise<Readonly<{ cluster: string | undefined }>> {
  // The cluster name is infra's, not the database's.
  const query = (sql: string) => repository.queryRows(sql);
  const own = await clusterGuard.widestOwnCluster(query);
  // system.replicas can see replicas system.clusters does not;
  // a read through fewer hosts would skip them.
  const replicaCount = await clusterGuard.maxReplicaHostCount(query);
  const reached = own.cluster === undefined ? 1 : own.hosts;
  if (replicaCount > reached) {
    throw new LwqlPrivateReplicasUnreachableError({ replicaCount, reached });
  }
  return { cluster: own.cluster };
}

/**
 * Private servers hide the named-collection list (`show_named_collections = 0`), so an empty
 * list proves nothing; a read of the project-keys view through it, on every replica, proves it.
 * Each replica mounts its own; a failed read throws the absent error caused by it.
 */
async function proveRenderedCollectionUsable({
  repository,
}: {
  repository: LangWatchQLProvisioningRepository;
}): Promise<void> {
  const { cluster } = await clusterOfEveryReplica({ repository });
  try {
    await repository.probePostgresCollection({
      collection: LWQL_RENDERED_NAMED_COLLECTION,
      relation: LWQL_PROJECT_KEYS_VIEW,
      schema: LWQL_SCOPED_SCHEMA,
      cluster,
    });
  } catch (error) {
    throw new LwqlPrivateCollectionAbsentError({
      collection: LWQL_RENDERED_NAMED_COLLECTION,
      cause: error,
    });
  }
}

function managedStatementsOf(
  repository: LangWatchQLProvisioningRepository,
): ManagedServerStatements {
  return {
    queryRows: (sql) => repository.queryRows(sql),
    command: async (sql) => {
      await repository.runStatements({ statements: [sql], failureLevel: "warn" });
    },
  };
}

/**
 * Refuses a private server its access model would reach only in part, and says whether the app
 * functions reach every replica. A managed one refuses the system tables a self-run one is judged
 * by, so there a throwaway user and function are created and read back on each replica.
 */
async function guardPrivateServer({
  repository,
  plan,
}: {
  repository: LangWatchQLProvisioningRepository;
  plan: LwqlConvergencePlan;
}): Promise<{ includeAppFunctions: boolean }> {
  if (plan.serverKind === "managed") {
    const statements = managedStatementsOf(repository);
    await managedReader.assertOnlyReader({
      statements,
      names: plan.names,
      sourceDatabase: plan.sourceDatabase(),
    });
    await managedGuard.assertUsersReplicate(statements);
    const includeAppFunctions = await managedGuard.functionsReplicate(statements);
    if (!includeAppFunctions) {
      logger.error(
        "lwql self-provisioning skipped the app functions: a function created on this managed ClickHouse did not reach every replica; LangWatchQL app functions stay refused on it",
      );
    }
    return { includeAppFunctions };
  }
  const includeAppFunctions = await appFunctionsProvisionable(repository);
  // Rendered: the reader comes from the server's users.d, so no access entity is written here.
  if (selfProvisioning.accessModelMode({ source: plan.settings }) === "sql") {
    await clusterGuard.assertSafe({
      query: (sql) => repository.queryRows(sql),
      source: plan.settings,
    });
  } else {
    await assertRenderedPrivateServer({ repository, names: plan.names });
  }
  return { includeAppFunctions };
}

/**
 * What a managed server asks of its reader: a plan refuses a profile naming more threads than it
 * allows, and its system logs are readable without a grant.
 */
async function readerTermsOn({
  repository,
  plan,
}: {
  repository: LangWatchQLProvisioningRepository;
  plan: LwqlConvergencePlan;
}): Promise<LwqlReaderTerms> {
  if (plan.serverKind !== "managed") return {};
  const limits = DEFAULT_LWQL_RESOURCE_LIMITS;
  const maxThreads = await repository.getThreadCap({ wanted: limits.maxThreads });
  const renamed = await repository.queryRows(LWQL_RENAMED_SYSTEM_TABLES_SQL);
  return {
    limits: { ...limits, maxThreads },
    hiddenSystemTables: hiddenSystemTablesOf({ renamed: renamed.map(({ name }) => String(name)) }),
    serverSettings: MANAGED_SERVER_QUERY_SETTINGS,
    policiesNamedByReader: true,
  };
}

/** A private server's PostgreSQL side: the collection its tables bind to, and its last step. */
interface PrivatePostgresSource {
  readonly collection: string;
  /** Runs once the server is guarded and before any table: writes and proves a managed login. */
  readonly install: () => Promise<void>;
}

/**
 * Shows the server can read PostgreSQL before anything is written on it: a self-run one through
 * the collection its config mounts, a managed one with the login to write or the one it holds.
 */
async function privatePostgresSourceOf({
  repository,
  plan,
}: {
  repository: LangWatchQLProvisioningRepository;
  plan: LwqlConvergencePlan;
}): Promise<PrivatePostgresSource> {
  const { names, postgresLogin: login, postgresRole: role = "" } = plan;
  if (plan.serverKind === "managed") {
    const collection = collectionBinding.namedCollection({ names, mode: "sql" });
    const { cluster } = await clusterOfEveryReplica({ repository });
    const target = { repository, collection, login, role, cluster };
    await managedPostgresLogin.assertAccepted(target);
    return { collection, install: () => managedPostgresLogin.install(target) };
  }
  const collection = LWQL_RENDERED_NAMED_COLLECTION;
  const server = await repository.readCollectionState({
    database: names.database,
    candidates: [collection],
  });
  if (!server.available.includes(collection)) await proveRenderedCollectionUsable({ repository });
  return { collection, install: () => Promise.resolve() };
}

/** The key map's half of the statements: pushed, PostgreSQL-engine, or with a local copy of it. */
async function keyMapOn({
  repository,
  plan: { names, keyMapMode },
  collection,
}: {
  repository: LangWatchQLProvisioningRepository;
  plan: LwqlConvergencePlan;
  /** The collection the PostgreSQL-engine tables bind to; none on a pushed server. */
  collection: string | undefined;
}) {
  if (collection === undefined) {
    return { pushedKeyMap: await readPushedKeyMapTable({ repository, names }) };
  }
  const postgres = { externalCollection: collection, postgresKeyMap: true };
  if (keyMapMode !== "local") return postgres;
  const { databaseEngine } = await readPushedKeyMapTable({ repository, names });
  return { ...postgres, localKeyMap: { databaseEngine } };
}

/**
 * Makes the local key map equal to PostgreSQL's before a view or a row policy reads it, so a mode
 * change shows no run an empty key map. A PostgreSQL that does not answer stops the server's run.
 */
async function fillLocalKeyMap({
  repository,
  plan,
  keyMap,
}: {
  repository: LangWatchQLProvisioningRepository;
  plan: LwqlConvergencePlan;
  keyMap: { externalCollection: string; localKeyMap: LwqlLocalKeyMapTable };
}): Promise<void> {
  const database = plan.sourceDatabase();
  const statements = keyMapStatements.separateStatements({
    names: plan.names,
    sourceDatabase: database,
    schema: LWQL_SCOPED_SCHEMA,
    ...keyMap,
  });
  await repository.runStatements({ statements, failureLevel: "error" });
  const statementsOf = managedStatementsOf(repository);
  const localKeys = LwqlLocalKeyMapClickHouseRepository.create({
    statements: {
      rows: (sql) => statementsOf.queryRows(sql),
      command: (sql) => statementsOf.command(sql),
    },
  });
  const { removed } = await localKeys.reconcile({ database });
  if (removed > 0) logger.info({ removed }, "lwql removed the local key rows of gone projects");
}

/**
 * In pushed mode the server reads no PostgreSQL: its collection is neither sought nor proven, and
 * its key map is a local table on the database's own engine, swapped where it holds another.
 */
export async function convergeLwqlPrivateRepository({
  repository,
  plan,
}: {
  repository: LangWatchQLProvisioningRepository;
  plan: LwqlConvergencePlan;
}): Promise<void> {
  const { names, request } = plan;
  const postgres =
    plan.keyMapMode === "pushed" ? undefined : await privatePostgresSourceOf({ repository, plan });
  const configStoreEntities = await repository.inventoryConfigStore({ names });
  const mode = selfProvisioning.accessModelMode({ source: plan.settings });
  const { includeAppFunctions } = await guardPrivateServer({ repository, plan });
  await postgres?.install();
  const readerTerms = await readerTermsOn({ repository, plan });
  const sourceDatabase = plan.sourceDatabase();
  const granted = await traceRemovalsGrantedOn({ repository, names, sourceDatabase });
  const filledTables = await filledTablesOn({ repository, sourceDatabase });
  const keyMap = await keyMapOn({ repository, plan, collection: postgres?.collection });
  const render = ({
    only,
    traceRemovalsGranted,
  }: {
    only?: string[];
    traceRemovalsGranted: boolean;
  }) =>
    selfProvisioning.clickHouseStatements({
      names,
      restrictedPassword: request.connection.password,
      sourceDatabase,
      postgres: { endpoint: request.endpoint, readerPassword: "" },
      // The scoped copies are the only relation the per-customer login reads.
      schema: LWQL_SCOPED_SCHEMA,
      includeAppFunctions,
      mode,
      ...keyMap,
      traceRemovalsGranted,
      filledTables,
      readerTerms,
      ...(only === undefined ? {} : { only }),
    });
  const run = async (statements: readonly string[]) =>
    (await repository.runStatements({ configStoreEntities, failureLevel: "error", statements }))
      .skipped;
  if ("localKeyMap" in keyMap) await fillLocalKeyMap({ repository, plan, keyMap });
  await run(render({ traceRemovalsGranted: granted }));
  await upgradeOnceGranted({
    repository,
    names,
    sourceDatabase,
    granted,
    rerun: (only) => run(render({ only, traceRemovalsGranted: true })),
  });
  if (plan.serverKind === "managed") {
    const statements = managedStatementsOf(repository);
    await managedReader.dropFormerPolicies({ statements, names, sourceDatabase });
  } else if (mode === "sql") {
    // A managed server's profile holds it from the start (readerTermsOn).
    await finalReadProfile.keep({ repository, names });
  }
}

/**
 * The task-launcher entry (`pnpm --filter @langwatch/tasks task lwql-provision`) — a thin
 * wrapper over {@link runLwqlProvisioningTask}, the whole contract; this class is only the
 * seam the catalogue resolves by name, with `database` from `TaskHost.requirePrisma()`.
 */
export class LwqlProvisionTask extends Task {
  readonly name = "lwql-provision";
  readonly description = "Provisions LangWatchQL's ClickHouse and PostgreSQL objects.";

  private constructor(
    private readonly inputs: {
      database: () => LwqlProvisioningDatabase;
      source: Record<string, string | undefined>;
      lookup: LwqlSecretLookup | undefined;
      lookupFamily: LwqlSecretFamilyLookup | undefined;
      skipped: boolean;
      failOnError: boolean;
    },
  ) {
    super();
  }

  /**
   * `database` is a thunk, not a resolved value, since resolving it (which
   * can throw) is deferred to `run()`. `skipped` is the boot chain's
   * `SKIP_LWQL_PROVISION=true` opt-out.
   */
  static create({
    database,
    source,
    lookup,
    lookupFamily,
    skipped = false,
    failOnError = false,
  }: {
    database: () => LwqlProvisioningDatabase;
    /** The environment the launching process was configured with. */
    source: Record<string, string | undefined>;
    /** The runner's secrets chain, so the passwords match what the api and worker derive. */
    lookup?: LwqlSecretLookup;
    /** The same chain's families, so each private reader's own password is the api's. */
    lookupFamily?: LwqlSecretFamilyLookup;
    skipped?: boolean;
    /** The upgrade's reconciler fails its run on a refusal; boot keeps the default. */
    failOnError?: boolean;
  }): LwqlProvisionTask {
    return new LwqlProvisionTask({
      database,
      source,
      lookup,
      lookupFamily,
      skipped,
      failOnError,
    });
  }

  async run(_input: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    if (this.inputs.skipped) {
      logger.info("SKIP_LWQL_PROVISION=true — skipping LangWatchQL provisioning");
      return;
    }
    await runLwqlProvisioningTask({
      database: this.inputs.database(),
      source: this.inputs.source,
      lookup: this.inputs.lookup,
      lookupFamily: this.inputs.lookupFamily,
      failOnError: this.inputs.failOnError,
    });
  }
}
