import {
  QueryTimeoutError,
  type AnalyticsApi,
  type LangWatchQLPassWindow,
  type LangWatchQLRunCaller,
} from "@langwatch/analytics-contract";
import {
  OnlineEvaluationTestUnavailableError,
  type OnlineEvaluationTestInput,
  type OnlineEvaluationTestPreview,
  type OnlineEvaluationTestPreviewInput,
  type OnlineEvaluationTestResult,
  type OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import {
  MonitorQueryInvalidError,
  type MonitorApi,
  type MonitorMatchPlan,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import { evaluatorDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import {
  DRAFT_TEST_CONCURRENCY,
  DRAFT_TEST_DEADLINE_MS,
  DRAFT_TEST_KEY_PAGES,
  DRAFT_TEST_WINDOW_MS,
  draftTestIssues,
  draftTestTraceOf,
  draftTraceIdsOf,
  draftVariablesOf,
  OUT_OF_TIME,
  TIMED_OUT,
  TOO_LARGE,
  TRACE_LEVEL_ONLY,
} from "../../../rules/evaluation-draft-test.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

const logger = createLogger("langwatch:evaluation:draft-test");

const COST_ID_RESOURCE = "evaluationtest";

const isoOf = (ms: number): string => Temporal.Instant.fromEpochMilliseconds(ms).toString();

type Draft = OnlineEvaluationTestInput["draft"];

type EvaluationDraftTestDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  monitors: Pick<MonitorApi, "describeQuery">;
  analytics: Pick<
    AnalyticsApi,
    | "resolveRunCaller"
    | "describeLangWatchQLStatement"
    | "validateLangWatchQL"
    | "executeLangWatchQLPass"
    | "hydrateLangWatchQLTextPage"
    | "assertLangWatchQLWithinBounds"
  >;
  runner: Pick<EvaluationVerdictRunService, "runDraft">;
  costs: Pick<EvaluationCostService, "recordEntry">;
  /** Whether the member holds `cost:view`, through the same protections trace reads use. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
  now?: () => number;
  deadlineMs?: number;
}>;

/** Settles as out of time once the test's deadline passes. */
function outOfTimeWhen(signal: AbortSignal): Promise<SingleEvaluationResult> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(TIMED_OUT);
    else signal.addEventListener("abort", () => resolve(TIMED_OUT), { once: true });
  });
}

/** The read, or a refusal as too slow once the test's deadline passes first. */
function beforeDeadline<T>({
  read,
  signal,
  deadlineMs,
}: {
  read: Promise<T>;
  signal: AbortSignal;
  deadlineMs: number;
}): Promise<T> {
  read.catch(() => undefined);
  const late = new Promise<never>((_, reject) => {
    const refuse = () => reject(new QueryTimeoutError(deadlineMs));
    if (signal.aborted) refuse();
    else signal.addEventListener("abort", refuse, { once: true });
  });
  return Promise.race([read, late]);
}

/** A thrown run as that trace's error: a handled refusal says why, anything else a reference. */
function failedRun({
  projectId,
  traceId,
  error,
}: {
  projectId: string;
  traceId: string;
  error: unknown;
}): SingleEvaluationResult {
  if (HandledError.isHandled(error)) {
    return { status: "error", error_type: error.code, details: error.message, traceback: [] };
  }
  const reference = generate("evaluation").toString();
  logger.error(
    {
      projectId,
      traceId,
      reference,
      error: error instanceof Error ? error.message : String(error),
    },
    "An online evaluation test's evaluator call failed",
  );
  const details = `The evaluator failed on this trace (reference ${reference}).`;
  return { status: "error", error_type: "EvaluationTestError", details, traceback: [] };
}

/** The draft's statement, accepted for the member, with the window its passes read. */
type DraftRead = Readonly<{
  caller: LangWatchQLRunCaller;
  plan: MonitorMatchPlan;
  window: LangWatchQLPassWindow;
}>;

/** The traces a test would judge, each with its variables, and the window they were read in. */
/** The listed traces, and those whose texts alone are past the page's bytes ceiling. */
type MatchedTraces = OnlineEvaluationTestPreview & Readonly<{ tooLarge: ReadonlySet<string> }>;

/** The answer for a member without `cost:view`: every cost reads null, as on a trace (ADR-245). */
function withoutCost(result: OnlineEvaluationTestResult): OnlineEvaluationTestResult {
  return {
    ...result,
    totalCostUsd: null,
    traces: result.traces.map((trace) => ({ ...trace, costUsd: null })),
  };
}

/**
 * Runs an unsaved online evaluation on a few traces of the last 7 days its query matches, as the
 * member: a keys pass, a page pass for the variables, then the draft evaluator on each. Nothing
 * is reported, no cap counts it, each priced call is an EVALUATION_TEST cost row. ADR-244.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
export class EvaluationDraftTestService {
  static create(deps: EvaluationDraftTestDeps): EvaluationDraftTestService {
    return new EvaluationDraftTestService(deps);
  }

  private constructor(private readonly deps: EvaluationDraftTestDeps) {}

  async test({
    input,
    by,
  }: {
    input: OnlineEvaluationTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestResult> {
    const result = await this.run({ input, by });
    const protections = await this.deps.traces.resolveViewerProtections({
      projectId: input.projectId,
      userId: by.id,
    });
    return protections.canSeeCosts === true ? result : withoutCost(result);
  }

  /**
   * The traces a test of the query would run on, with their variables: the test's reads alone,
   * under the same flag, refusals and deadline. No judge runs and no cost is written.
   */
  async preview({
    input,
    by,
  }: {
    input: OnlineEvaluationTestPreviewInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestPreview> {
    const { projectId, query, limit } = input;
    const signal = AbortSignal.timeout(this.deadlineMs());
    const { window, traces, hasMore } = await this.matched({
      projectId,
      level: "trace",
      query,
      limit,
      userId: by.id,
      signal,
    });
    return { window, traces, hasMore };
  }

  private async run({
    input,
    by,
  }: {
    input: OnlineEvaluationTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestResult> {
    const { projectId, draft, limit, traceIds } = input;
    const signal = AbortSignal.timeout(this.deadlineMs());
    const matched = await this.matched({
      projectId,
      level: draft.level,
      query: draft.query,
      limit,
      ...(traceIds === undefined ? {} : { traceIds }),
      userId: by.id,
      signal,
    });
    const { window, hasMore } = matched;
    if (matched.traces.length === 0) {
      return { window, traces: [], hasMore, totalCostUsd: 0, hasLateCosts: false };
    }
    const traces = await this.judgeAll({
      projectId,
      draft,
      userId: by.id,
      signal,
      inputs: matched.traces,
      tooLarge: matched.tooLarge,
    });
    const totalCostUsd = traces.reduce((sum, trace) => sum + (trace.costUsd ?? 0), 0);
    const hasLateCosts = traces.some((trace) => trace.details === TIMED_OUT.details);
    return { window, traces, hasMore, totalCostUsd, hasLateCosts };
  }

  /**
   * The read a test and a preview share: flag, refusals, a keys pass, a page pass, all before the
   * deadline. Given `traceIds`, the page pass alone reads them through the statement, so an id the
   * query does not match in the window comes back with no row and is left out (ADR-244).
   */
  private async matched({
    projectId,
    level,
    query,
    limit,
    traceIds: wanted,
    userId,
    signal,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    limit: number;
    traceIds?: readonly string[];
    userId: string;
    signal: AbortSignal;
  }): Promise<MatchedTraces> {
    const deadlineMs = this.deadlineMs();
    const bounded = <T>(read: Promise<T>) => beforeDeadline({ read, signal, deadlineMs });
    if (!(await bounded(this.deps.flag.isOn(projectId)))) {
      throw new OnlineEvaluationTestUnavailableError();
    }
    const read = await bounded(this.readOf({ projectId, level, query, userId }));
    const sql = query;
    const matched =
      wanted === undefined
        ? await bounded(this.matchedTraceIds({ read, sql, want: limit + 1, signal }))
        : { ids: [...new Set(wanted)], more: false };
    const traceIds = wanted === undefined ? matched.ids.slice(0, limit) : matched.ids;
    const window = { from: isoOf(read.window.fromMs), to: isoOf(this.now()) };
    const hasMore = matched.ids.length > traceIds.length || matched.more;
    if (traceIds.length === 0) return { window, traces: [], hasMore, tooLarge: new Set() };

    const byTrace = new Map<string, Record<string, unknown>>();
    // A page cut at the hydrated-bytes ceiling leaves out rows that still match: read those ids
    // again, until a page is complete or a read brings no new row. Ids still missing after a cut
    // page are too large to read alone: they are listed and answered as that, never dropped.
    let pending = traceIds;
    let tooLarge = new Set<string>();
    while (pending.length > 0) {
      await bounded(this.deps.analytics.assertLangWatchQLWithinBounds({ projectId }));
      const page = await bounded(
        this.deps.analytics.hydrateLangWatchQLTextPage({
          ...this.passCaller(read),
          sql,
          calls: this.callsOf({ projectId, sql, read }),
          traceIds: pending,
          window: read.window,
        }),
      );
      for (const row of page.rows) byTrace.set(String(row.TraceId), row);
      const missing = pending.filter((id) => !byTrace.has(id));
      if (page.isComplete) break;
      if (missing.length === pending.length) {
        tooLarge = new Set(missing);
        break;
      }
      pending = missing;
    }
    const kept = traceIds.filter((id) => byTrace.has(id) || tooLarge.has(id));
    const traces = kept.map((traceId) => ({
      traceId,
      variables: draftVariablesOf({ row: byTrace.get(traceId), plan: read.plan }),
    }));
    return { window, traces, hasMore, tooLarge };
  }

  /**
   * Up to `want` distinct matched traces. Keys come in trace order, so when the statement repeats
   * a trace's row the read goes on after the last key, for a few pages; `more` if rows were left.
   * Nothing more is counted or read once the deadline has passed.
   */
  private async matchedTraceIds({
    read,
    sql,
    want,
    signal,
  }: {
    read: DraftRead;
    sql: string;
    want: number;
    signal: AbortSignal;
  }): Promise<{ ids: string[]; more: boolean }> {
    const ids: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < DRAFT_TEST_KEY_PAGES; page++) {
      signal.throwIfAborted();
      await this.deps.analytics.assertLangWatchQLWithinBounds({
        projectId: read.caller.project.id,
      });
      signal.throwIfAborted();
      const keys = await this.deps.analytics.executeLangWatchQLPass({
        ...this.passCaller(read),
        sql,
        pass: {
          kind: "keys",
          keyColumns: [],
          limit: want,
          ...(after === undefined ? {} : { after: { traceId: after, spanId: null } }),
        },
        window: read.window,
      });
      const pageIds = draftTraceIdsOf(keys.rows);
      ids.push(...pageIds.filter((id) => !ids.includes(id)));
      if (keys.rows.length < want || ids.length >= want) return { ids, more: false };
      after = pageIds.at(-1);
    }
    return { ids, more: true };
  }

  /** Describes the draft and refuses one that cannot be tested, before any trace is read. */
  private async readOf({
    projectId,
    level,
    query,
    userId,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    userId: string;
  }): Promise<DraftRead> {
    if (level !== "trace") throw new MonitorQueryInvalidError([TRACE_LEVEL_ONLY]);
    const described = await this.deps.monitors.describeQuery({ projectId, level, query });
    if (!described.valid) throw new MonitorQueryInvalidError(described.issues);
    const statement = await this.deps.analytics.describeLangWatchQLStatement({
      projectId,
      sql: query,
    });
    const issues = statement.valid
      ? draftTestIssues({ selections: statement.selections, plan: described.matchPlan })
      : statement.issues.map((issue) => ({ field: "query" as const, ...issue }));
    if (issues.length > 0) throw new MonitorQueryInvalidError(issues);
    const caller = await this.deps.analytics.resolveRunCaller({ userId, projectId });
    return {
      caller,
      plan: described.matchPlan,
      window: { fromMs: this.now() - DRAFT_TEST_WINDOW_MS },
    };
  }

  private passCaller({ caller }: DraftRead) {
    return {
      project: caller.project,
      protections: caller.protections,
      isInstantEvalsEnabled: false,
    };
  }

  /** The app-function calls the page hydrates, as the validator records them for the member. */
  private callsOf({ projectId, sql, read }: { projectId: string; sql: string; read: DraftRead }) {
    return this.deps.analytics.validateLangWatchQL({
      projectId,
      protections: read.caller.protections,
      sql,
      isInstantEvalsEnabled: false,
    }).appFunctions;
  }

  /** Runs every trace, a few at a time; a trace not started before the deadline is skipped. */
  private async judgeAll({
    projectId,
    draft,
    userId,
    signal,
    inputs,
    tooLarge,
  }: {
    projectId: string;
    draft: Draft;
    userId: string;
    signal: AbortSignal;
    inputs: readonly Readonly<{ traceId: string; variables: Record<string, unknown> }>[];
    tooLarge: ReadonlySet<string>;
  }): Promise<OnlineEvaluationTestTrace[]> {
    const traces: OnlineEvaluationTestTrace[] = [];
    for (let start = 0; start < inputs.length; start += DRAFT_TEST_CONCURRENCY) {
      const batch = inputs.slice(start, start + DRAFT_TEST_CONCURRENCY);
      const judged = await Promise.all(
        batch.map(async (input) => {
          const result = await this.resultOf({ projectId, draft, userId, signal, input, tooLarge });
          return draftTestTraceOf({ ...input, result });
        }),
      );
      traces.push(...judged);
    }
    return traces;
  }

  /** A trace too large to read, or one past the deadline, gets its answer without a call. */
  private async resultOf({
    projectId,
    draft,
    userId,
    signal,
    input,
    tooLarge,
  }: {
    projectId: string;
    draft: Draft;
    userId: string;
    signal: AbortSignal;
    input: Readonly<{ traceId: string; variables: Record<string, unknown> }>;
    tooLarge: ReadonlySet<string>;
  }): Promise<SingleEvaluationResult> {
    if (tooLarge.has(input.traceId)) return TOO_LARGE;
    if (signal.aborted) return OUT_OF_TIME;
    return this.judgeOne({ projectId, draft, userId, signal, ...input });
  }

  /**
   * One call; a failure is that trace's error, never the whole test's. A call still running at the
   * deadline answers as out of time; it is told to stop, and its cost is written if it finishes.
   */
  private async judgeOne({
    projectId,
    draft,
    userId,
    traceId,
    variables,
    signal,
  }: {
    projectId: string;
    draft: Draft;
    userId: string;
    traceId: string;
    variables: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<SingleEvaluationResult> {
    const run = Promise.resolve()
      .then(() =>
        this.deps.runner.runDraft({
          projectId,
          evaluatorType: draft.evaluatorType,
          data: evaluatorDataOfVariables({ evaluatorType: draft.evaluatorType, variables }),
          settings: draft.settings,
          engine: draft.engine,
          ...(draft.workflowId === undefined ? {} : { workflowId: draft.workflowId }),
          ...(draft.evaluatorVersion === undefined
            ? {}
            : { evaluatorVersion: draft.evaluatorVersion }),
          signal,
        }),
      )
      .then((result) => {
        void this.recordCost({ projectId, draft, userId, traceId, result });
        return result;
      })
      .catch((error: unknown) => failedRun({ projectId, traceId, error }));
    return Promise.race([run, outOfTimeWhen(signal)]);
  }

  /** The call's cost row; one that cannot be written is logged, and the verdict still answers. */
  private async recordCost({
    projectId,
    draft,
    userId,
    traceId,
    result,
  }: {
    projectId: string;
    draft: Draft;
    userId: string;
    traceId: string;
    result: SingleEvaluationResult;
  }): Promise<void> {
    const cost = result.status === "error" ? null : result.cost;
    if (!cost || !(cost.amount > 0)) return;
    try {
      await this.deps.costs.recordEntry({
        id: generate(COST_ID_RESOURCE).toString(),
        projectId,
        costType: "EVALUATION_TEST",
        costName: draft.evaluatorType,
        referenceType: "PROJECT",
        referenceId: projectId,
        amount: cost.amount,
        currency: cost.currency,
        extraInfo: { trace_id: traceId, user_id: userId },
      });
    } catch (error) {
      logger.error(
        { projectId, traceId, error: error instanceof Error ? error.message : String(error) },
        "An online evaluation test's cost row could not be written",
      );
    }
  }

  private deadlineMs(): number {
    return this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
