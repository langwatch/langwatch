/**
 * Orders catalog policy, validation, reserved-window resolution, restricted execution, then
 * advisory diagnostics; the database row policy is the real isolation boundary. Nothing is cut:
 * a bare statement gets the default `LIMIT`, and an oversized result is `lwql_result_too_large`.
 */

import {
  LangWatchQLDatasetNotOnServerError,
  LangWatchQLParameterMissingError,
  LangWatchQLUnavailableError,
  langWatchQLPassSchema,
  type LangWatchQLEvalGate,
  type LangWatchQLExecuteInput,
  type LangWatchQLMemberScope,
  type LangWatchQLPassInput,
  type LangWatchQLProjectSetExecuteInput,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
  type LangWatchQLSchema,
  type LangWatchQLTimeWindow,
  type TraceSource,
} from "@langwatch/analytics-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type { LangWatchQLHydrationService } from "../features/hydration/services/langwatch-ql-hydration.service.ts";
import {
  type LangWatchQLCapabilityDomain,
  type LangWatchQLExecutorRepository,
  type LangWatchQLResultLimits,
  type LangWatchQLRoute,
  type LangWatchQLRouter,
  PLAIN_CAPABILITY_DOMAIN,
} from "../repositories/langwatch-ql-executor.repository.ts";
import { qualifyTableName } from "../rules/langwatch-ql-policy.rules.ts";
import {
  assertNoUnsupportedTableModifiers,
  readableMemberWindows,
} from "../rules/langwatch-ql-query-scope.rules.ts";
import { assertNoReservedNameAssigned } from "../rules/langwatch-ql-reserved-names.rules.ts";
import { DEFAULT_LWQL_RESULT_LIMITS } from "../rules/langwatch-ql-result-limits.rules.ts";
import { runNotes } from "../rules/langwatch-ql-run-notes.rules.ts";
import { buildRunParams, resolveRunSources } from "../rules/langwatch-ql-run-params.rules.ts";
import {
  langWatchQLExecutionParameters,
  langWatchQLMissingParameters,
  type ValidatedLangWatchQL,
} from "../rules/langwatch-ql-validation-shape.rules.ts";
import type { LwqlCatalogue } from "../rules/lwql-catalogue.rules.ts";
import { LWQL_CATALOG, LWQL_VIEW_CATALOG } from "../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLCapabilityService } from "./langwatch-ql-capability.service.ts";
import { LangWatchQLCompletenessService } from "./langwatch-ql-completeness.service.ts";
import { LangWatchQLExecutionService } from "./langwatch-ql-execution.service.ts";
import { LangWatchQLExtractionService } from "./langwatch-ql-extraction.service.ts";
import { LangWatchQLPassRunService } from "./langwatch-ql-pass-run.service.ts";
import type { LangWatchQLPlacementGateService } from "./langwatch-ql-placement-gate.service.ts";
import { LangWatchQLPolicyValidationService } from "./langwatch-ql-policy-validation.service.ts";
import type { LangWatchQLRunTelemetryService } from "./langwatch-ql-run-telemetry.service.ts";
import { LangWatchQLSchemaService } from "./langwatch-ql-schema.service.ts";
import { LangWatchQLTimeWindowService } from "./langwatch-ql-time-window.service.ts";

const lwqlCapability = LangWatchQLCapabilityService.create();
const timeWindows = LangWatchQLTimeWindowService.create();
const lwqlSchema = LangWatchQLSchemaService.create();
const lwqlCompleteness = LangWatchQLCompletenessService.create();
const lwqlPassRun = LangWatchQLPassRunService.create();

const logger = createLogger("langwatch:analytics:lwql");

export interface LangWatchQLServiceDependencies {
  /**
   * How queries reach the database, or `null` on a deployment with no LangWatchQL
   * identity provisioned — in which case every query is refused rather than run
   * with weaker guarantees.
   */
  readonly executor: LangWatchQLRouter | null;
  /** Every run passes this before its route is asked (ADR-200): placement, then provisioning. */
  readonly placement: Pick<LangWatchQLPlacementGateService, "admit">;
  /** Database the LangWatchQL views live in, and what unqualified names resolve to. */
  readonly database: string;
  readonly views?: readonly LangWatchQLViewDefinition[];
  /** Who may read each view's table and column; `LWQL_CATALOG` unless a test narrows it. */
  readonly catalog?: LwqlCatalogue;
  readonly limits?: LangWatchQLResultLimits;
  /** The clock the diagnostics ask "has this period finished yet" against. */
  readonly now?: () => Instant;
  /**
   * Turns the keys an app function answered with into values. Absent only in a suite measuring
   * the database's own answer, which then comes back as the database gave it.
   */
  readonly hydration?: Pick<LangWatchQLHydrationService, "hydrate">;
  /**
   * Judges the eval columns once hydration left their text in place (Alex, 2026-10-06, "Judge
   * cycle"). Absent only in a suite that judges nothing; an eval column then keeps its text.
   */
  readonly judging?: Pick<InstantEvalApi, "judgeQuery" | "getJudgeLimits">;
  /** Milliseconds on a monotonic clock, for the elapsed time hydration and judging add. */
  readonly stopwatch?: () => number;
  /** Counts each answered run: the instance the app's doors count refused runs on. */
  readonly runTelemetry: Pick<LangWatchQLRunTelemetryService, "recordAnswered" | "fieldsFor">;
}

export class LangWatchQLService {
  private readonly views: readonly LangWatchQLViewDefinition[];
  private readonly catalog: LwqlCatalogue;
  private readonly policyValidation: LangWatchQLPolicyValidationService;
  private readonly execution: LangWatchQLExecutionService;

  /** Releases the transport the executor holds, where it holds one. */
  async close(): Promise<void> {
    await this.deps.executor?.close();
  }

  private constructor(private readonly deps: LangWatchQLServiceDependencies) {
    this.views = deps.views ?? LWQL_VIEW_CATALOG;
    this.catalog = deps.catalog ?? LWQL_CATALOG;
    this.policyValidation = LangWatchQLPolicyValidationService.create({
      views: this.views,
      catalog: this.catalog,
    });
    this.execution = LangWatchQLExecutionService.create({
      views: this.views,
      limits: deps.limits ?? DEFAULT_LWQL_RESULT_LIMITS,
      now: deps.now ?? nowInstant,
      stopwatch: deps.stopwatch ?? (() => performance.now()),
      extraction: LangWatchQLExtractionService.create({
        hydration: deps.hydration,
        judging: deps.judging,
      }),
      runTelemetry: deps.runTelemetry,
    });
  }

  static create(deps: LangWatchQLServiceDependencies): LangWatchQLService {
    return new LangWatchQLService(deps);
  }

  /** Whether this deployment has a LangWatchQL identity to run a query as. */
  get available(): boolean {
    return this.deps.executor != null;
  }

  /** The database this deployment's LangWatchQL views live in. */
  get database(): string {
    return this.deps.database;
  }

  /** The LangWatchQL schema this caller's permissions unlock. */
  describeSchema({
    protections,
    isInstantEvalsEnabled,
  }: {
    protections: LangWatchQLProtections;
    /** Whether the eval functions are published as available. */
    isInstantEvalsEnabled?: boolean;
  }): LangWatchQLSchema {
    return lwqlSchema.describe({
      database: this.deps.database,
      protections,
      views: this.views,
      catalog: this.catalog,
      isInstantEvalsEnabled: isInstantEvalsEnabled === true,
    });
  }

  /**
   * Decides whether a statement may run for these permissions, without running
   * it — steps 2 and 3 of the order this file documents.
   */
  validate({
    projectId,
    protections,
    sql,
    parameters,
    timeWindow,
    lists,
    isInstantEvalsEnabled,
    database = this.deps.database,
  }: {
    /** Logged with a refusal. The database, not this, decides the tenant. */
    readonly projectId: string;
    readonly protections: LangWatchQLProtections;
    readonly sql: string;
    readonly parameters?: Readonly<Record<string, unknown>>;
    /** The period the surface is showing, when one is asking. */
    readonly timeWindow?: LangWatchQLTimeWindow;
    /**
     * The origins and projects the surface binds the two list names to. Absent, a statement
     * that declares them is checked against the default sources and no project (nothing runs).
     */
    readonly lists?: Readonly<{ sources: readonly TraceSource[]; projects: readonly string[] }>;
    /**
     * Whether this caller may call an eval function. The surface answers it —
     * the flag for this project, in this caller's scope. Absent means no.
     */
    readonly isInstantEvalsEnabled?: boolean;
    /**
     * The database the statement may name and unqualified names resolve to. A run passes its
     * route's; a save names none and is judged against the shared one, with no routing.
     */
    readonly database?: string;
  }): ValidatedLangWatchQL {
    assertNoReservedNameAssigned(sql);
    const validation = this.policyValidation.validate({
      projectId,
      database,
      protections,
      sql,
      isInstantEvalsEnabled: isInstantEvalsEnabled === true,
    });

    // The granularity rules ride on every validate -- persisted saves AND
    // ad-hoc execution, since execute() calls validate() -- which is what
    // makes REST saves, tRPC saves and workbench runs refuse identically.
    timeWindows.assertGranularityDeclaration(validation.parameters);

    // Before the missing-parameter check, never after: an injected window IS a
    // value, and checking first would refuse every period-aware statement for
    // the two names the surface was about to supply.
    const window = timeWindows.resolveTimeWindow({
      declared: validation.parameters,
      ...(parameters ? { parameters } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      lists: lists ?? { sources: resolveRunSources(undefined), projects: [] },
    });

    const missing = langWatchQLMissingParameters({ declared: validation.parameters, window });
    if (missing.length > 0) {
      throw new LangWatchQLParameterMissingError(missing);
    }

    return {
      ...validation,
      followsTimeWindow: window.followsTimeWindow,
      followsSources: window.followsSources,
      ...(window.parameters ? { boundParameters: window.parameters } : {}),
      awaitingTimeWindow: window.awaitingTimeWindow,
    };
  }

  /**
   * Decides whether a run may start: the placement gate, then the route, then the statement
   * against the route's database. The gate's and the route's refusals come before the statement's.
   */
  async validateForRun(
    input: Omit<Parameters<LangWatchQLService["validate"]>[0], "database">,
  ): Promise<ValidatedLangWatchQL> {
    const { database, capabilityDomain } = await this.admittedRoute({
      tenantIds: [input.projectId],
    });
    const validation = this.validate({ ...input, database });
    this.assertNoPostgresResidentDataset({ validation, database, capabilityDomain });
    return validation;
  }

  /**
   * A pushed organisation's own server has no PostgreSQL link, so a statement naming a dataset
   * that lives in PostgreSQL is refused by name, before any SQL runs. Other placements are not.
   */
  private assertNoPostgresResidentDataset({
    validation,
    database,
    capabilityDomain,
  }: {
    validation: ValidatedLangWatchQL;
    database: string;
    capabilityDomain: LangWatchQLCapabilityDomain;
  }): void {
    if (capabilityDomain.kind !== "organisation") return;
    const resident = new Map(
      this.views
        .filter((view) => view.postgres !== undefined)
        .map((view) => [qualifyTableName({ table: view.name, defaultDatabase: database }), view]),
    );
    const named = validation.tables.find((table) => resident.has(table));
    if (named === undefined) return;
    const dataset = resident.get(named)?.name ?? named;
    logger.info({ dataset }, "LangWatchQL refused: dataset not on this organisation's server");
    throw new LangWatchQLDatasetNotOnServerError({ dataset });
  }

  /** The result with what the run was bound to, and the notes on what limited or ignored it. */
  private withRunNotes({
    result,
    validation,
    granularity,
    followedWindow,
    memberWindows,
    sources,
  }: {
    result: LangWatchQLQueryResult;
    validation: ValidatedLangWatchQL;
    granularity: Parameters<typeof langWatchQLExecutionParameters>[0]["granularity"];
    followedWindow: LangWatchQLTimeWindow | undefined;
    memberWindows: Parameters<typeof runNotes>[0]["memberWindows"];
    sources: Parameters<typeof runNotes>[0]["sources"];
  }): LangWatchQLQueryResult {
    return {
      ...result,
      params: buildRunParams({
        bound: langWatchQLExecutionParameters({ validation, granularity }),
        followedWindow,
      }),
      diagnostics: [
        ...result.diagnostics,
        ...runNotes({
          memberWindows,
          sources,
          followsSources: validation.followsSources,
          granularity,
        }),
      ],
    };
  }

  /**
   * Validates a submitted statement against this caller's permissions, then
   * executes it as the restricted identity, over the one project it is bound to.
   */
  execute({
    project,
    ...input
  }: LangWatchQLExecuteInput & LangWatchQLEvalGate): Promise<LangWatchQLQueryResult> {
    return this.executeForProjects({ ...input, projects: [project] });
  }

  /**
   * The placement gate, then the route, once and before anything is judged (ADR-200): a refused
   * run resolves no route and builds no routed executor. With no executor there is no route: the
   * run is judged on the shared database, then refused by `requireExecutor`: policy refusal first.
   */
  private async admittedRoute({ tenantIds }: { readonly tenantIds: readonly string[] }): Promise<{
    readonly executor?: LangWatchQLExecutorRepository;
    readonly database: string;
    readonly capabilityDomain: LangWatchQLCapabilityDomain;
  }> {
    const { executor } = this.deps;
    if (!executor)
      return { database: this.deps.database, capabilityDomain: PLAIN_CAPABILITY_DOMAIN };

    await this.deps.placement.admit({ projectIds: tenantIds });
    const route: LangWatchQLRoute = await executor.resolveRoute({ tenantIds });
    return {
      executor: route.executor,
      database: route.database ?? this.deps.database,
      capabilityDomain: route.capabilityDomain ?? PLAIN_CAPABILITY_DOMAIN,
    };
  }

  /**
   * Fails closed. Checked at run time rather than in the constructor, so a deployment with no
   * LangWatchQL identity still serves the schema endpoint and refuses per request.
   */
  private requireExecutor({
    executor,
    tenantIds,
    kind,
  }: {
    readonly executor: LangWatchQLExecutorRepository | undefined;
    readonly tenantIds: readonly string[];
    readonly kind: "query" | "pass";
  }): LangWatchQLExecutorRepository {
    if (executor) return executor;

    logger.error(
      { projectIds: tenantIds },
      `LangWatchQL ${kind} refused: no restricted identity is provisioned`,
    );

    throw new LangWatchQLUnavailableError();
  }

  /**
   * Re-validates the statement with the full policy, then runs it inside the fixed wrapper its
   * pass names as the caller's restricted identity. Only the statement is walked: the wrapper
   * holds it in a subquery, where the policy would refuse a top-level app function.
   */
  async executePass({
    project,
    protections,
    sql,
    parameters,
    pass,
    isInstantEvalsEnabled,
  }: LangWatchQLPassInput & LangWatchQLEvalGate): Promise<LangWatchQLQueryResult> {
    const wrapper = langWatchQLPassSchema.parse(pass);
    const {
      executor: routed,
      database,
      capabilityDomain,
    } = await this.admittedRoute({ tenantIds: [project.id] });
    const validation = this.validate({
      projectId: project.id,
      database,
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      lists: { sources: resolveRunSources(undefined), projects: [project.id] },
      isInstantEvalsEnabled: isInstantEvalsEnabled === true,
    });
    this.assertNoPostgresResidentDataset({ validation, database, capabilityDomain });
    timeWindows.resolveRunGranularityOrRefuseUnfilled({
      declared: validation.parameters,
      ...(parameters ? { parameters } : {}),
      awaitingTimeWindow: validation.awaitingTimeWindow,
    });
    // A pass is not scoped, so the FINAL/SAMPLE refusal runs here too.
    assertNoUnsupportedTableModifiers({ sql, views: this.views, database });
    const executor = this.requireExecutor({
      executor: routed,
      tenantIds: [project.id],
      kind: "pass",
    });
    return lwqlPassRun.runAs({
      executor,
      sql,
      pass: wrapper,
      database,
      views: this.views,
      bound: validation.boundParameters,
      tenantCapability: lwqlCapability.tenantCapabilitySet({
        secrets: [project.lwqlKey],
        domain: capabilityDomain,
      }),
      projectIds: [project.id],
    });
  }

  /** The same, over every project in the set — an API key's readable projects. */
  async executeForProjects({
    projects,
    protections,
    sql,
    parameters,
    timeWindow,
    granularitySeconds,
    onBudgetOverflow,
    sources,
    memberWindows: requestedWindows,
    isInstantEvalsEnabled,
    signal,
    telemetry,
  }: LangWatchQLProjectSetExecuteInput &
    LangWatchQLEvalGate &
    LangWatchQLMemberScope): Promise<LangWatchQLQueryResult> {
    const projectIds = projects.map((project) => project.id);
    // Both the run and its completeness read take their windows from here, never the request's.
    const memberWindows =
      requestedWindows && readableMemberWindows({ projects, memberWindows: requestedWindows });
    const boundSources = resolveRunSources(sources);
    const {
      executor: routed,
      database,
      capabilityDomain,
    } = await this.admittedRoute({ tenantIds: projectIds });
    const validation = this.validate({
      projectId: projectIds.join(",") || "(none)",
      database,
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      lists: { sources: boundSources, projects: projectIds },
      isInstantEvalsEnabled: isInstantEvalsEnabled === true,
    });
    this.assertNoPostgresResidentDataset({ validation, database, capabilityDomain });
    const granularity = timeWindows.resolveRunGranularityOrRefuseUnfilled({
      declared: validation.parameters,
      ...(parameters ? { parameters } : {}),
      ...(granularitySeconds !== undefined ? { granularitySeconds } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      ...(onBudgetOverflow ? { onBudgetOverflow } : {}),
      awaitingTimeWindow: validation.awaitingTimeWindow,
    });
    const executor = this.requireExecutor({
      executor: routed,
      tenantIds: projectIds,
      kind: "query",
    });

    const tenantCapability = lwqlCapability.tenantCapabilitySet({
      secrets: projects.map((project) => project.lwqlKey),
      domain: capabilityDomain,
    });
    // Only a statement that follows the window reads within it; one with its own range, such
    // as month to date, would lose Langy traces older than the window from the origin lookup.
    const followedWindow = validation.followsTimeWindow ? timeWindow : void 0;
    const result = await this.execution.execute({
      executor,
      database,
      projects,
      protections,
      sql,
      validation,
      granularity,
      tenantCapability,
      ...(memberWindows ? { memberWindows } : {}),
      ...(followedWindow ? { timeWindow: followedWindow } : {}),
      ...(signal ? { signal } : {}),
      telemetry,
    });
    // After the main query, never beside it: a refused or failed query costs no second read.
    const completeness = await lwqlCompleteness.assess({
      executor,
      tenantCapability,
      projectIds,
      validation,
      database,
      views: this.views,
      ...(memberWindows ? { memberWindows } : {}),
      timeWindow: followedWindow,
      granularitySeconds: granularity.followsGranularity ? granularity.granularitySeconds : void 0,
    });

    const limited = this.withRunNotes({
      result,
      validation,
      granularity,
      followedWindow,
      memberWindows,
      sources,
    });
    if (completeness.kind !== "reported") return limited;
    return { ...limited, completeness: completeness.completeness };
  }
}

/**
 * The `analytics.*` namespace the catalog documents, used when the deployment
 * names no other.
 */
export const DEFAULT_LWQL_DATABASE = "analytics";
