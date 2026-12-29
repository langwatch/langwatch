/**
 * Runs a LangWatchQL statement that passed every gate as the restricted identity, then shapes
 * the answer: byte ceiling, hydration and judging, diagnostics. Gates live in the caller.
 */

import {
  LangWatchQLResultTooLargeError,
  QueryMemoryExceededError,
  QueryScanLimitExceededError,
  QueryTimeoutError,
  type LangWatchQLCaller,
  type LangWatchQLMemberWindow,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
  type LangWatchQLRunTelemetry,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import type { LangWatchQLSlowQueryThresholds } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { createLogger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type {
  LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
  LangWatchQLResultLimits,
} from "../repositories/langwatch-ql-executor.repository.ts";
import { timeWindowReads } from "../rules/langwatch-ql-diagnostics-shape.rules.ts";
import { hydratableProjects, scopeLangWatchQL } from "../rules/langwatch-ql-query-scope.rules.ts";
import { limitAdvice, readReports } from "../rules/langwatch-ql-time-window-hints.rules.ts";
import {
  langWatchQLExecutionParameters,
  langWatchQLRowLimitedSql,
  type ValidatedLangWatchQL,
} from "../rules/langwatch-ql-validation-shape.rules.ts";
import type { LangWatchQLKeyedFloorGate } from "../rules/lwql-view-dedup-shape.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "./langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLDiagnosticsService } from "./langwatch-ql-diagnostics.service.ts";
import type { LangWatchQLExtractionService } from "./langwatch-ql-extraction.service.ts";
import { LangWatchQLFlooredReadService } from "./langwatch-ql-floored-read.service.ts";
import type { LangWatchQLRunTelemetryService } from "./langwatch-ql-run-telemetry.service.ts";
import type { LangWatchQLGranularityResolution } from "./langwatch-ql-time-window.service.ts";

const flooredRead = LangWatchQLFlooredReadService.create();
const catalogShapes = LangWatchQLCatalogShapesService.create();

const logger = createLogger("langwatch:analytics:lwql");

type LangWatchQLExecutionDependencies = {
  readonly views: readonly LangWatchQLViewDefinition[];
  readonly limits: LangWatchQLResultLimits;
  /** The clock the diagnostics ask "has this period finished yet" against. */
  readonly now: () => Instant;
  /** Milliseconds on a monotonic clock, for the elapsed time hydration and judging add. */
  readonly stopwatch: () => number;
  readonly extraction: Pick<LangWatchQLExtractionService, "hydrate">;
  /** Counts each answered run; the app's one instance, which counts its doors' refusals too. */
  readonly runTelemetry: Pick<LangWatchQLRunTelemetryService, "recordAnswered" | "fieldsFor">;
  /** When a run earns the `SLOW_QUERY` note; the shipped thresholds unless a test lowers them. */
  readonly slowQueryThresholds?: LangWatchQLSlowQueryThresholds;
};

type LangWatchQLExecutionInput = {
  readonly executor: LangWatchQLExecutorRepository;
  /** The database this run's route names; where unqualified views resolve. */
  readonly database: string;
  readonly projects: readonly LangWatchQLCaller[];
  readonly protections: LangWatchQLProtections;
  readonly sql: string;
  readonly validation: ValidatedLangWatchQL;
  readonly granularity: LangWatchQLGranularityResolution;
  readonly tenantCapability: string;
  /** An aggregate's members and where each is read from; absent on a plain project. */
  readonly memberWindows?: readonly LangWatchQLMemberWindow[];
  /** The window the statement follows, which bounds the origin lookup; absent, none does. */
  readonly timeWindow?: LangWatchQLTimeWindow;
  readonly signal?: AbortSignal;
  /** Who ran it: the caller and the widget's ids on the log line, the caller on the metrics. */
  readonly telemetry?: LangWatchQLRunTelemetry | undefined;
  /** The keyed floors the run reads: the release flags on for every project it reads. */
  readonly keyedFloor?: LangWatchQLKeyedFloorGate;
};

export class LangWatchQLExecutionService {
  /** Builds the runner over views, limits, clocks and services; the database comes per run. */
  static create(deps: LangWatchQLExecutionDependencies): LangWatchQLExecutionService {
    return new LangWatchQLExecutionService(deps);
  }

  private readonly diagnostics: LangWatchQLDiagnosticsService;

  private constructor(private readonly deps: LangWatchQLExecutionDependencies) {
    this.diagnostics = LangWatchQLDiagnosticsService.create(
      deps.slowQueryThresholds ? { slowQueryThresholds: deps.slowQueryThresholds } : {},
    );
  }

  /**
   * Runs a statement that passed every gate as the restricted identity, and
   * shapes what came back with the facts those gates recorded.
   */
  async execute({
    projects,
    protections,
    signal,
    telemetry,
    ...run
  }: LangWatchQLExecutionInput): Promise<LangWatchQLQueryResult> {
    const { database, validation, granularity, memberWindows, keyedFloor = false } = run;
    const execution = await this.runRestricted({ ...run, projects, protections, keyedFloor }).catch(
      (error: unknown) => {
        throw this.withReads({ error, validation, database, keyedFloor, protections });
      },
    );
    const hydrationStartedMs = this.deps.stopwatch();
    // A widget's eval results are kept under the widget; any other query's under itself.
    const widgetId = telemetry?.widgetId;
    const answer = await this.deps.extraction.hydrate({
      projects: hydratableProjects({ projects, memberWindows }),
      protections,
      validation,
      execution,
      ...(signal ? { signal } : {}),
      ...(widgetId === undefined ? {} : { source: { kind: "dashboard" as const, id: widgetId } }),
    });
    // The database's own time plus what hydration spent reading and judging: a judged query
    // that took three seconds must not report the sixty milliseconds ClickHouse saw of it.
    const elapsedMs =
      execution.statistics.elapsedMs + Math.round(this.deps.stopwatch() - hydrationStartedMs);

    // The facts the walk recorded, plus what actually came back. Both halves
    // are needed and neither is re-derived: a rule about the query's shape
    // reads `validation`, a rule about the answer reads the rows.
    const diagnostics = this.diagnostics.diagnose({
      validation,
      database,
      views: this.deps.views,
      columns: answer.columns,
      rows: answer.rows,
      now: this.deps.now(),
      ...(answer.appFunctions ? { appFunctions: answer.appFunctions } : {}),
      // The database's own time: the 60 s refusal the note warns of counts only that, and the
      // read is what its fixes change. Judging time is not the read's.
      statistics: { ...execution.statistics, rowsReturned: answer.rows.length },
      keyedFloor,
    });

    const outcome = this.deps.runTelemetry.recordAnswered({
      telemetry,
      target: run.executor.target,
      rowsReturned: answer.rows.length,
      rowsRead: execution.statistics.rowsRead,
      elapsedMs,
    });
    logger.info(
      {
        ...this.deps.runTelemetry.fieldsFor({ telemetry, sql: run.sql }),
        outcome,
        projectIds: projects.map((project) => project.id),
        tables: validation.tables,
        rowsReturned: answer.rows.length,
        rowsRead: execution.statistics.rowsRead,
        elapsedMs,
        diagnostics: diagnostics.map((diagnostic) => diagnostic.code),
        followsTimeWindow: validation.followsTimeWindow,
        followsGranularity: granularity.followsGranularity,
        followsSources: validation.followsSources,
      },
      "LangWatchQL executed",
    );

    return {
      columns: answer.columns,
      rows: answer.rows,
      // Hydration can drop trailing rows at its own ceiling: the count is what the caller received.
      statistics: { ...execution.statistics, elapsedMs, rowsReturned: answer.rows.length },
      diagnostics,
      followsTimeWindow: validation.followsTimeWindow,
      followsGranularity: granularity.followsGranularity,
      ...(granularity.granularitySeconds === undefined
        ? {}
        : { granularitySeconds: granularity.granularitySeconds }),
      ...(granularity.coarsenedFromSeconds === undefined
        ? {}
        : { coarsenedFromSeconds: granularity.coarsenedFromSeconds }),
    };
  }

  /** The statement as the database runs it, refused when its rows outgrow `maxResultBytes`. */
  private async runRestricted({
    executor,
    database,
    projects,
    protections,
    sql,
    validation,
    granularity,
    tenantCapability,
    memberWindows,
    timeWindow,
    keyedFloor,
  }: Omit<LangWatchQLExecutionInput, "signal" | "telemetry" | "keyedFloor"> & {
    keyedFloor: LangWatchQLKeyedFloorGate;
  }): Promise<LangWatchQLExecutionResult> {
    const { views, limits } = this.deps;
    // The resolved record plus the step this run was bucketed at, when the
    // statement declares the parameter. Built unconditionally and omitted when
    // empty, so an unparameterised query keeps the request shape it had.
    const executionParameters = langWatchQLExecutionParameters({ validation, granularity });

    // The submitted statement with a default `LIMIT` when the caller named none, so an
    // unbounded query is capped rather than streamed.
    const scoped = scopeLangWatchQL({
      sql: langWatchQLRowLimitedSql({ sql, validation, maxRows: limits.maxRows }),
      database,
      views,
      ...(timeWindow ? { timeWindow } : {}),
      ...(memberWindows ? { memberWindows } : {}),
      projectIds: projects.map((project) => project.id),
      hiddenAttributes: protections.hiddenAttributes,
    });
    const request = {
      sql: scoped,
      // The resolved record, not the caller's: it is the one carrying the
      // window this surface injected AND the step this run was bucketed at.
      // `validation.boundParameters` is the wrong half: it predates the
      // granularity merge, so passing it drops `period_granularity_seconds`.
      ...(Object.keys(executionParameters).length > 0 ? { parameters: executionParameters } : {}),
      tenantCapability,
      projectIds: projects.map(({ id }) => id),
    };
    const execution = await flooredRead.execute({
      executor,
      request,
      database,
      views,
      blocks: validation.blocks,
      keyedFloor,
    });
    // Refused rather than cut: a body that looks whole but is missing its tail is the worse
    // failure for an analytics caller. The row count is already bounded by the LIMIT above.
    this.assertResultWithinByteCeiling({ rows: execution.rows });
    return execution;
  }

  /**
   * A memory, scan or time refusal again, carrying which views the run read, how far each
   * window reached, and the hint for the likeliest cause leading its tips, for the database that
   * stopped it. Catalog names only. Any other failure passes through unchanged.
   */
  private withReads({
    error,
    validation,
    database,
    keyedFloor,
    protections,
  }: {
    error: unknown;
    validation: ValidatedLangWatchQL;
    database: string;
    keyedFloor: LangWatchQLKeyedFloorGate;
    protections: LangWatchQLProtections;
  }): unknown {
    const isLimit =
      error instanceof QueryMemoryExceededError ||
      error instanceof QueryScanLimitExceededError ||
      error instanceof QueryTimeoutError;
    if (!isLimit) return error;
    const { views } = this.deps;
    const reads = readReports({
      reads: timeWindowReads({ validation, database, views, keyedFloor }),
      gatedColumns: catalogShapes.gatedColumns({ protections, views }),
    });
    const stoppedBy = error instanceof QueryTimeoutError ? error.stoppedBy : undefined;
    const { hint, ignoresTimeRange } = limitAdvice({
      reads,
      isPostgresStop: stoppedBy === "postgresql",
    });
    const options = {
      reasons: error.reasons,
      meta: { reads, ...(ignoresTimeRange ? { ignoresTimeRange } : {}) },
      ...(hint ? { hint } : {}),
    };
    // Memory keeps the registry's tips: ClickHouse filters rows before it groups, sorts or joins.
    if (error instanceof QueryMemoryExceededError) return new QueryMemoryExceededError(options);
    // For the others those tips, a shorter period or a filter, would change nothing.
    const tips = ignoresTimeRange ? { tips: [] } : {};
    if (error instanceof QueryScanLimitExceededError) {
      return new QueryScanLimitExceededError({ ...options, ...tips });
    }
    const { durationMs, hint: ownHint } = error.meta;
    return new QueryTimeoutError(Number(durationMs), {
      ...options,
      ...tips,
      ...(hint || typeof ownHint !== "string" ? {} : { hint: ownHint }),
    });
  }

  /** @throws {LangWatchQLResultTooLargeError} when the rows' JSON exceeds `maxResultBytes`. */
  private assertResultWithinByteCeiling({
    rows,
  }: {
    readonly rows: readonly Record<string, unknown>[];
  }): void {
    const { maxResultBytes } = this.deps.limits;
    let bytes = 0;
    for (const row of rows) {
      bytes += JSON.stringify(row)?.length ?? 0;
      if (bytes > maxResultBytes) {
        throw new LangWatchQLResultTooLargeError(maxResultBytes);
      }
    }
  }
}
