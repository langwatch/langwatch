/**
 * Runs dashboard widget queries against the real LangWatchQL endpoint.
 * `executeQuery` (the live chart) and `runStandalone` (the drawer's Run
 * button) share one validation gate, so a query runs identically either way.
 */

import {
  findLangWatchQLMissingGates,
  type LangWatchQLAcceptedGranularityStep,
  type LangWatchQLGranularityStep,
  type LangWatchQLQueryResult,
  type LangWatchQLRunTelemetryRequest,
} from "@langwatch/analytics-contract";
import type {
  ChartFrameDashboardContext,
  ChartQueryError,
  ChartQueryResult,
} from "@langwatch/analytics-contract/chart-frame-protocol";
import { toChartQueryResult } from "@langwatch/analytics-contract/chart-frame-protocol";
import {
  type DashboardWidgetQuery,
  validateDashboardWidgetQueryParams,
} from "@langwatch/analytics-contract/dashboard-widget-definition";
import { isForbiddenAnswer } from "@langwatch/browser-host/session-version";
import { explainAnyError } from "@langwatch/handled-error/presentation";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { nowInstant } from "@langwatch/time";
import { createContext, useCallback, useContext, useMemo, useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import type { ChartFrameExecuteQuery } from "../../../behavior/frame-bridge.ts";
import { createLangWatchQLExecute } from "../../../behavior/lwql-execute.ts";
import { PROJECT_NOT_FOUND_CODE } from "../../../model/dashboard-widget/widget-completeness.ts";
import { widgetServerHint } from "../../../model/dashboard-widget/widget-limit-failure.ts";
import type { LangWatchQLParameterValue } from "../../../model/lwql-request-state.ts";
import {
  type DataFromReading,
  type DataFromReads,
  dataFromRunProjects,
} from "../../dashboards/model/board-data-from.ts";
import { heldQueryError } from "../../dashboards/model/widget-refusal.ts";
import { runSources } from "../../dashboards/model/widget-sources.ts";
import type { PickableProject } from "../model/query-projects.ts";
import {
  type KeepAnswersFor,
  type KeptAnswer,
  type KeptWidgetAnswers,
  useKeptWidgetAnswers,
} from "./use-kept-widget-answers.ts";

/**
 * The diagnostics that say the server limited a run, shown on the card as one (i) line.
 * SOURCES_IGNORED is left to the sources line: its text is for the query's author.
 */
const LIMIT_DIAGNOSTIC_CODES: readonly string[] = ["SHARE_WINDOW_LIMITED", "GRANULARITY_COARSENED"];

/** The messages a card's (i) line shows for one run's diagnostics (dashboards-v2 AC213). */
export function cardLimitMessages(
  diagnostics: readonly { code: string; message: string }[],
): string[] {
  return diagnostics
    .filter(({ code }) => LIMIT_DIAGNOSTIC_CODES.includes(code))
    .map(({ message }) => message);
}

/**
 * What a board's widgets that name no project read: the Data from saved with it, or the project
 * that stores a board with no product (ADR-004); undefined, the project in view.
 */
export const BoardDataFromContext = createContext<DataFromReads | undefined>(void 0);

/** How a board stands to what its widgets that name no project read (ADR-004). */
export type BoardSource = Readonly<{
  /** How the reader stands to it; undefined on a board that reads the project in view. */
  reading: DataFromReading | undefined;
  /** It is a Data from saved with the board, not the board's own project. */
  isSaved: boolean;
  /** The board has no product, so a query keeps at least one project someone picked. */
  needsProject: boolean;
}>;

/** What the editor and every run ask before a query naming no project is run. */
export const BoardSourceContext = createContext<BoardSource>({
  reading: void 0,
  isSaved: false,
  needsProject: false,
});

/** Projects a card or the editor names without asking: my coding agents and the one in view. */
export const KnownProjectsContext = createContext<readonly PickableProject[]>([]);

/** The `projects` a query's run sends, named one by one, never "all"; none, the bound project. */
function runProjectsField({
  query,
  dataFrom,
}: {
  query: Pick<DashboardWidgetQuery, "projects">;
  dataFrom: DataFromReads | undefined;
}): { projects?: readonly string[] } {
  const projects = dataFromRunProjects({ reads: dataFrom, named: query.projects });
  return projects ? { projects } : {};
}

/** The one gate before a run: a source it may read, then the parameters its query declares. */
function checkRun({
  query,
  params,
  reading,
}: {
  query: DashboardWidgetQuery;
  params: Readonly<Record<string, unknown>>;
  reading: DataFromReading | undefined;
}) {
  const held = heldQueryError({ reading, query });
  if (held) return { ok: false as const, error: held };
  return validateDashboardWidgetQueryParams({ query, params });
}

/** The named query and its checked parameters; none for one that would not be run now. */
function findRunnableQuery({
  queries,
  queryName,
  params,
  reading,
}: {
  queries: readonly DashboardWidgetQuery[];
  queryName: string;
  params: Readonly<Record<string, unknown>>;
  reading: DataFromReading | undefined;
}) {
  const query = queries.find((candidate) => candidate.name === queryName);
  if (!query) return void 0;
  const validation = checkRun({ query, params, reading });
  return validation.ok ? { query, params: validation.params } : void 0;
}

/** Widgets run against the last 24 hours at an hourly step — no toolbar. */
const DEFAULT_GRANULARITY: LangWatchQLGranularityStep = 3600;

export interface QueryLastRun {
  readonly ranAt: number;
  readonly result?: ChartQueryResult;
  readonly error?: ChartQueryError;
}

/** Whether the server refused the reader, not the query: what they saw before goes too. */
function refusesReader(error: unknown): boolean {
  const handled = readHandledError(error);
  if (handled?.code === PROJECT_NOT_FOUND_CODE || handled?.httpStatus === 401) return true;
  return isForbiddenAnswer(error);
}

/** Maps whatever `execute` throws to the same shape a declared-param rejection carries. */
function toChartQueryError(error: unknown): ChartQueryError {
  // ADR-045: registry copy only, with the lwql_* code riding along.
  const explained = explainAnyError(error);
  const handled = readHandledError(error);
  // A refusal about what the reader may see, not about the query: the card says so.
  const missingGates =
    handled?.code === "lwql_not_permitted"
      ? findLangWatchQLMissingGates(handled.meta.violations)
      : [];
  const hint = handled ? widgetServerHint(handled) : undefined;
  return {
    code: handled?.code ?? "unknown",
    title: explained.title,
    message: explained.description,
    ...(handled?.retryable === true ? { retryable: true } : {}),
    ...(missingGates.length > 0 ? { missingGates } : {}),
    ...(missingGates.length > 0 || refusesReader(error) ? { refused: true } : {}),
    ...(hint === undefined ? {} : { hint }),
  };
}

/** Keeps what `run` answers under `asked`, or drops what was kept when the reader is refused. */
async function runAndKeep({
  answers,
  asked,
  run,
}: {
  answers: KeptWidgetAnswers;
  asked: object;
  run: () => Promise<ChartQueryResult>;
}): Promise<ChartQueryResult> {
  try {
    const result = await run();
    answers.keep({ asked, result });
    return result;
  } catch (error) {
    if (toChartQueryError(error).refused) answers.drop(asked);
    throw error;
  }
}

export interface DashboardWidgetExecutorOverrides {
  /** Replaces the "last 24 hours from mount" default — the dashboard's own period. */
  readonly timeWindow?: { start: number; end: number };
  /** Replaces {@link DEFAULT_GRANULARITY} — the dashboard's own step. */
  readonly granularitySeconds?: LangWatchQLAcceptedGranularityStep;
  /** The placed widget its runs are for, for their log line; absent in the editor's preview. */
  readonly telemetry?: LangWatchQLRunTelemetryRequest;
  /** Keeps each answer for the reader's return to the board; absent in the editor's preview. */
  readonly keepFor?: KeepAnswersFor;
}

/** The ids a widget's runs are logged under, apart, so a hook can depend on them by value. */
function telemetryIdsOf(
  overrides: DashboardWidgetExecutorOverrides | undefined,
): Partial<LangWatchQLRunTelemetryRequest> {
  return overrides?.telemetry ?? {};
}

/** The ids put back together for the request; none when the run is no placed widget's. */
function runTelemetryOf({
  dashboardId,
  widgetId,
  templateId,
}: Partial<LangWatchQLRunTelemetryRequest>): LangWatchQLRunTelemetryRequest | undefined {
  if (widgetId === void 0) return void 0;
  return {
    widgetId,
    ...(dashboardId === void 0 ? {} : { dashboardId }),
    ...(templateId === void 0 ? {} : { templateId }),
  };
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: splits would scatter closured state.
export function useDashboardWidgetExecutor(
  projectId: string,
  queries: DashboardWidgetQuery[],
  overrides?: DashboardWidgetExecutorOverrides,
) {
  const utils = analyticsApi.useUtils();
  // The playground editor has no period control, so it defaults to a fixed
  // window computed once at mount; a dashboard card passes its own via
  // `overrides.timeWindow` instead, tracking the grid's period control.
  const [mountWindow] = useState<{ start: number; end: number }>(() => {
    const end = nowInstant().epochMilliseconds;
    return { start: end - 24 * 60 * 60 * 1000, end };
  });
  const pageWindow = overrides?.timeWindow ?? mountWindow;
  const granularitySeconds: LangWatchQLAcceptedGranularityStep =
    overrides?.granularitySeconds ?? DEFAULT_GRANULARITY;
  // By value, not by object: a caller that builds the ids afresh each render keeps one run.
  const { dashboardId, widgetId, templateId } = telemetryIdsOf(overrides);
  const dataFrom = useContext(BoardDataFromContext);
  const { reading } = useContext(BoardSourceContext);
  const execute = useMemo(
    () =>
      createLangWatchQLExecute({
        transport: {
          mutate: (input, options) => utils.client.analytics.lwql.query.mutate(input, options),
        },
        projectId,
      }),
    [utils, projectId],
  );
  const answers = useKeptWidgetAnswers({ projectId, keepFor: overrides?.keepFor });
  const [lastRuns, setLastRuns] = useState<Record<string, QueryLastRun>>({});

  // What the server limited, per statement: the (i) line a card shows (dashboards-v2 AC213).
  const [limitsBySql, setLimitsBySql] = useState<Record<string, readonly string[]>>({});
  const noteLimits = useCallback(
    ({ query, result }: { query: string; result: LangWatchQLQueryResult }) => {
      const messages = cardLimitMessages(result.diagnostics);
      setLimitsBySql((prev) =>
        prev[query]?.join() === messages.join() ? prev : { ...prev, [query]: messages },
      );
    },
    [],
  );
  const limits = useMemo(() => [...new Set(Object.values(limitsBySql).flat())], [limitsBySql]);

  const recordRun = useCallback((name: string, run: QueryLastRun) => {
    setLastRuns((prev) => ({ ...prev, [name]: run }));
  }, []);

  /** All a run sends but its window and its log ids: what its answer is kept under. */
  const askedOf = useCallback(
    ({
      query,
      params,
    }: {
      query: Pick<DashboardWidgetQuery, "name" | "sql" | "sources" | "projects">;
      params: Readonly<Record<string, LangWatchQLParameterValue>>;
    }) => ({
      sql: query.sql,
      parameters: params,
      granularitySeconds,
      sources: runSources(query),
      ...runProjectsField({ query, dataFrom }),
    }),
    [granularitySeconds, dataFrom],
  );

  const runValidated = useCallback(
    async (
      query: Pick<DashboardWidgetQuery, "name" | "sql" | "sources" | "projects">,
      params: Readonly<Record<string, LangWatchQLParameterValue>>,
      signal?: AbortSignal,
    ): Promise<ChartQueryResult> => {
      const asked = askedOf({ query, params });
      const telemetry = runTelemetryOf({ dashboardId, widgetId, templateId });
      const run = async () => {
        const answer = await execute(
          { ...asked, timeWindow: pageWindow, telemetry },
          // `execute` requires a signal; callers without one (e.g. `runStandalone`)
          // get a fresh controller's signal, which simply never aborts.
          { signal: signal ?? new AbortController().signal },
        );
        noteLimits({ query: query.sql, result: answer });
        return toChartQueryResult(answer);
      };
      return runAndKeep({ answers, asked, run });
    },
    [execute, askedOf, answers, pageWindow, noteLimits, dashboardId, widgetId, templateId],
  );

  /** What this query was last answered with; none for one that would not be run now. */
  const readEarlier = useCallback(
    ({
      queryName,
      params,
    }: {
      queryName: string;
      params: Readonly<Record<string, unknown>>;
    }): KeptAnswer | undefined => {
      const runnable = findRunnableQuery({ queries, queryName, params, reading });
      return runnable && answers.read(askedOf(runnable));
    },
    [queries, reading, answers, askedOf],
  );

  const executeQuery: ChartFrameExecuteQuery = useCallback(
    async ({ queryName, params, signal }) => {
      const query = queries.find((q) => q.name === queryName);
      if (!query) {
        const error: ChartQueryError = {
          code: "dashboard_widget_query_not_found",
          title: "Unknown query",
          message: `This widget has no query named "${queryName}".`,
        };
        recordRun(queryName, { ranAt: nowInstant().epochMilliseconds, error });
        throw error;
      }
      const validation = checkRun({ query, params, reading });
      if (!validation.ok) {
        recordRun(queryName, { ranAt: nowInstant().epochMilliseconds, error: validation.error });
        throw validation.error;
      }
      try {
        const result = await runValidated(query, validation.params, signal);
        recordRun(queryName, { ranAt: nowInstant().epochMilliseconds, result });
        return result;
      } catch (error) {
        const shaped = toChartQueryError(error);
        recordRun(queryName, { ranAt: nowInstant().epochMilliseconds, error: shaped });
        throw shaped;
      }
    },
    [queries, reading, recordRun, runValidated],
  );

  /**
   * Fills every declared parameter from its default, so a required
   * parameter with no default simply fails validation — the same outcome
   * a disabled button would express, through the one validation path.
   */
  const runStandalone = useCallback(
    async (query: DashboardWidgetQuery) => {
      const validation = checkRun({ query, params: {}, reading });
      if (!validation.ok) {
        recordRun(query.name, { ranAt: nowInstant().epochMilliseconds, error: validation.error });
        return;
      }
      try {
        const result = await runValidated(query, validation.params);
        recordRun(query.name, { ranAt: nowInstant().epochMilliseconds, result });
      } catch (error) {
        recordRun(query.name, {
          ranAt: nowInstant().epochMilliseconds,
          error: toChartQueryError(error),
        });
      }
    },
    [reading, recordRun, runValidated],
  );

  const params: Pick<ChartFrameDashboardContext, "timeWindow" | "granularitySeconds"> = useMemo(
    () => ({
      timeWindow: { start: pageWindow.start, end: pageWindow.end },
      granularitySeconds,
    }),
    [pageWindow, granularitySeconds],
  );

  return { executeQuery, readEarlier, runStandalone, params, lastRuns, limits };
}
