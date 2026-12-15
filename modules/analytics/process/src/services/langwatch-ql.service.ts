/**
 * Orders catalog policy, validation, reserved-window resolution, restricted execution, then
 * advisory diagnostics; the database row policy is the real isolation boundary. Nothing is cut:
 * a bare statement gets the default `LIMIT`, and an oversized result is `lwql_result_too_large`.
 */

import {
  LangWatchQLParameterMissingError,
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
import type { LangWatchQLSlowQueryThresholds } from "@langwatch/analytics-contract/langwatch-ql-limits";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import type { LangWatchQLHydrationService } from "../features/hydration/services/langwatch-ql-hydration.service.ts";
import {
  type LangWatchQLResultLimits,
  type LangWatchQLRouter,
  type LangWatchQLTarget,
} from "../repositories/langwatch-ql-executor.repository.ts";
import { assertNoPostgresResidentDataset } from "../rules/langwatch-ql-dataset-residency.rules.ts";
import {
  assertNoUnsupportedTableModifiers,
  isScopingWindow,
  readableMemberWindows,
  scopeLangWatchQL,
} from "../rules/langwatch-ql-query-scope.rules.ts";
import {
  assertNoReservedNameAssigned,
  assertNoTwinParameterNamed,
} from "../rules/langwatch-ql-reserved-names.rules.ts";
import { DEFAULT_LWQL_RESULT_LIMITS } from "../rules/langwatch-ql-result-limits.rules.ts";
import { resolveRunSources } from "../rules/langwatch-ql-run-params.rules.ts";
import {
  langWatchQLMissingParameters,
  type ValidatedLangWatchQL,
} from "../rules/langwatch-ql-validation-shape.rules.ts";
import type { LwqlCatalogue } from "../rules/lwql-catalogue.rules.ts";
import { LWQL_CATALOG, LWQL_VIEW_CATALOG } from "../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLCapabilityService } from "./langwatch-ql-capability.service.ts";
import { LangWatchQLExecutionService } from "./langwatch-ql-execution.service.ts";
import { LangWatchQLExtractionService } from "./langwatch-ql-extraction.service.ts";
import { LangWatchQLPassRunService } from "./langwatch-ql-pass-run.service.ts";
import type { LangWatchQLPlacementGateService } from "./langwatch-ql-placement-gate.service.ts";
import { LangWatchQLPolicyValidationService } from "./langwatch-ql-policy-validation.service.ts";
import { LangWatchQLProjectSetRunService } from "./langwatch-ql-project-set-run.service.ts";
import {
  type LangWatchQLFlagLookup,
  LangWatchQLReleaseFlagsService,
} from "./langwatch-ql-release-flags.service.ts";
import { LangWatchQLRouteService } from "./langwatch-ql-route.service.ts";
import type { LangWatchQLRunTelemetryService } from "./langwatch-ql-run-telemetry.service.ts";
import { LangWatchQLSchemaService } from "./langwatch-ql-schema.service.ts";
import { LangWatchQLTimeBoundService } from "./langwatch-ql-time-bound.service.ts";
import { LangWatchQLTimeWindowService } from "./langwatch-ql-time-window.service.ts";

const lwqlCapability = LangWatchQLCapabilityService.create();
const timeWindows = LangWatchQLTimeWindowService.create();
const lwqlSchema = LangWatchQLSchemaService.create();
const lwqlPassRun = LangWatchQLPassRunService.create();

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
  /** When a run earns the `SLOW_QUERY` note; the shipped thresholds unless a test lowers them. */
  readonly slowQueryThresholds?: LangWatchQLSlowQueryThresholds;
  /** Counts each answered run: the instance the app's doors count refused runs on. */
  readonly runTelemetry: Pick<LangWatchQLRunTelemetryService, "recordAnswered" | "fieldsFor">;
  /**
   * Per-project release flags (`release_lwql_keyed_floor`, `release_lwql_keyed_floor_more_views`,
   * `release_lwql_require_time_bound`); absent, every one is off.
   */
  readonly releaseFlags?: LangWatchQLFlagLookup;
}

/** Where a run leaves the ClickHouse its route chose, for the count of a run refused after it. */
export interface LangWatchQLRunPlacement {
  target: LangWatchQLTarget;
}

type LangWatchQLPlacedRun = Readonly<{ placement?: LangWatchQLRunPlacement }>;

export class LangWatchQLService {
  private readonly views: readonly LangWatchQLViewDefinition[];
  private readonly catalog: LwqlCatalogue;
  private readonly policyValidation: LangWatchQLPolicyValidationService;
  private readonly route: LangWatchQLRouteService;
  private readonly releaseFlags: LangWatchQLReleaseFlagsService;
  private readonly timeBound: LangWatchQLTimeBoundService;
  private readonly projectSetRun: LangWatchQLProjectSetRunService;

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
    const execution = LangWatchQLExecutionService.create({
      views: this.views,
      limits: deps.limits ?? DEFAULT_LWQL_RESULT_LIMITS,
      now: deps.now ?? nowInstant,
      stopwatch: deps.stopwatch ?? (() => performance.now()),
      extraction: LangWatchQLExtractionService.create({
        hydration: deps.hydration,
        judging: deps.judging,
      }),
      runTelemetry: deps.runTelemetry,
      ...(deps.slowQueryThresholds ? { slowQueryThresholds: deps.slowQueryThresholds } : {}),
    });
    this.projectSetRun = LangWatchQLProjectSetRunService.create({ execution, views: this.views });
    this.route = LangWatchQLRouteService.create({
      executor: deps.executor,
      placement: deps.placement,
      database: deps.database,
    });
    this.releaseFlags = LangWatchQLReleaseFlagsService.create(
      deps.releaseFlags ? { isEnabled: deps.releaseFlags } : {},
    );
    this.timeBound = LangWatchQLTimeBoundService.create({
      policyValidation: this.policyValidation,
      releaseFlags: this.releaseFlags,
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
    timeZone,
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
    /** The reader's IANA zone, for a statement that declares the time zone; UTC when absent. */
    readonly timeZone?: string | undefined;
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
    assertNoTwinParameterNamed({ sql, ...(parameters ? { parameters } : {}) });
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
      timeZone,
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
    const { executor, database, capabilityDomain } = await this.route.admittedRoute({
      tenantIds: [input.projectId],
    });
    const validation = this.validate({ ...input, database });
    assertNoPostgresResidentDataset({ validation, views: this.views, database, capabilityDomain });
    await this.timeBound.assertTimeBound({
      executor,
      validation,
      database,
      protections: input.protections,
      projectIds: [input.projectId],
    });
    return validation;
  }

  /**
   * Refuses saving a statement its run would refuse `TIME_RANGE_REQUIRED` while the flag is on for
   * every project that run reads (`projects`, or `projectId` when none is named), the run's own
   * rule (analytics ADR-010). Any other refusal is the run's: flag off, a save is unchanged.
   */
  assertSavedTimeBound({
    projectId,
    projects,
    sql,
    protections,
  }: {
    readonly projectId: string;
    readonly projects?: readonly string[] | null | undefined;
    readonly sql: string;
    readonly protections: LangWatchQLProtections;
  }): Promise<void> {
    return this.timeBound.assertSavedTimeBound({
      sql,
      database: this.deps.database,
      protections,
      projectIds: projects?.length ? projects : [projectId],
    });
  }

  /**
   * Validates a submitted statement against this caller's permissions, then
   * executes it as the restricted identity, over the one project it is bound to.
   */
  execute({
    project,
    ...input
  }: LangWatchQLExecuteInput &
    LangWatchQLEvalGate &
    LangWatchQLPlacedRun): Promise<LangWatchQLQueryResult> {
    return this.executeForProjects({ ...input, projects: [project] });
  }

  /**
   * Re-validates the statement with the full policy, then runs it inside the fixed wrapper its
   * pass names as the caller's restricted identity. Only the statement is walked: the wrapper
   * holds it in a subquery. A `window` cuts every view at its time column (ADR-244).
   */
  async executePass({
    project,
    protections,
    sql,
    parameters,
    pass,
    window: requested,
    isInstantEvalsEnabled,
  }: LangWatchQLPassInput & LangWatchQLEvalGate): Promise<LangWatchQLQueryResult> {
    const window = requested && isScopingWindow(requested) ? requested : undefined;
    const wrapper = langWatchQLPassSchema.parse(pass);
    const {
      executor: routed,
      database,
      capabilityDomain,
    } = await this.route.admittedRoute({ tenantIds: [project.id] });
    const validation = this.validate({
      projectId: project.id,
      database,
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      lists: { sources: resolveRunSources(undefined), projects: [project.id] },
      isInstantEvalsEnabled: isInstantEvalsEnabled === true,
    });
    assertNoPostgresResidentDataset({ validation, views: this.views, database, capabilityDomain });
    if (!window) {
      await this.timeBound.assertTimeBound({
        executor: routed,
        validation,
        database,
        protections,
        projectIds: [project.id],
      });
    }
    timeWindows.resolveRunGranularityOrRefuseUnfilled({
      declared: validation.parameters,
      ...(parameters ? { parameters } : {}),
      awaitingTimeWindow: validation.awaitingTimeWindow,
    });
    // An unwindowed pass is not scoped, so the FINAL/SAMPLE refusal runs here too.
    const runSql = window
      ? scopeLangWatchQL({
          sql,
          database,
          views: this.views,
          memberWindows: [{ projectId: project.id, from: window.fromMs }],
          projectIds: [project.id],
        })
      : sql;
    if (!window) assertNoUnsupportedTableModifiers({ sql, views: this.views, database });
    const executor = this.route.getExecutor({
      executor: routed,
      tenantIds: [project.id],
      kind: "pass",
    });
    return lwqlPassRun.runAs({
      executor,
      sql: runSql,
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
    timeZone,
    memberWindows: requestedWindows,
    isInstantEvalsEnabled,
    signal,
    telemetry,
    timeBoundExemption,
    placement,
  }: LangWatchQLProjectSetExecuteInput &
    LangWatchQLEvalGate &
    LangWatchQLMemberScope &
    LangWatchQLPlacedRun): Promise<LangWatchQLQueryResult> {
    const projectIds = projects.map((project) => project.id);
    // Both the run and its completeness read take their windows from here, never the request's.
    const memberWindows =
      requestedWindows && readableMemberWindows({ projects, memberWindows: requestedWindows });
    const route = await this.route.admittedRoute({ tenantIds: projectIds });
    if (placement && route.executor) placement.target = route.executor.target;
    const { database, capabilityDomain } = route;
    const validation = this.validate({
      projectId: projectIds.join(",") || "(none)",
      database,
      protections,
      sql,
      ...(parameters ? { parameters } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      lists: { sources: resolveRunSources(sources), projects: projectIds },
      timeZone,
      isInstantEvalsEnabled: isInstantEvalsEnabled === true,
    });
    assertNoPostgresResidentDataset({ validation, views: this.views, database, capabilityDomain });
    await this.timeBound.assertTimeBound({
      executor: route.executor,
      validation,
      database,
      protections,
      projectIds,
      timeBoundExemption,
    });
    const granularity = timeWindows.resolveRunGranularityOrRefuseUnfilled({
      declared: validation.parameters,
      ...(parameters ? { parameters } : {}),
      ...(granularitySeconds !== undefined ? { granularitySeconds } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      ...(onBudgetOverflow ? { onBudgetOverflow } : {}),
      awaitingTimeWindow: validation.awaitingTimeWindow,
    });
    const executor = this.route.getExecutor({
      executor: route.executor,
      tenantIds: projectIds,
      kind: "query",
    });
    const tenantCapability = lwqlCapability.tenantCapabilitySet({
      secrets: projects.map((project) => project.lwqlKey),
      domain: capabilityDomain,
    });
    // The run and its completeness read both follow it, so the two count the same rows.
    const keyedFloor = await this.releaseFlags.isKeyedFloorOn({
      sql,
      views: this.views,
      projectIds,
    });
    return this.projectSetRun.run({
      executor,
      database,
      projects,
      protections,
      sql,
      validation,
      granularity,
      tenantCapability,
      keyedFloor,
      sources,
      telemetry,
      ...(memberWindows ? { memberWindows } : {}),
      ...(timeWindow ? { timeWindow } : {}),
      ...(signal ? { signal } : {}),
    });
  }
}

/**
 * The `analytics.*` namespace the catalog documents, used when the deployment
 * names no other.
 */
export const DEFAULT_LWQL_DATABASE = "analytics";
