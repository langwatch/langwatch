import {
  type AnalyticsApi,
  type LangWatchQLPassWindow,
  type LangWatchQLRunCaller,
  type LangWatchQLTimeWindow,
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
import {
  MonitorQueryInvalidError,
  monitorScheduleSchema,
  type MonitorApi,
  type MonitorMatchPlan,
  type MonitorSchedule,
} from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  batchTimeWindowOf,
  getLatestClosedBatchWindow,
} from "../../../rules/evaluation-batch.rules.ts";
import { readsConversationsView } from "../../../rules/evaluation-conversation.rules.ts";
import {
  deterministicResultOf,
  isQueryEngine,
} from "../../../rules/evaluation-deterministic.rules.ts";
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
  DRAFT_CONVERSATION_KEY,
  draftPageConversationIdsOf,
  draftConversationsOf,
  withoutCost,
} from "../../../rules/evaluation-draft-test.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { beforeDeadline, outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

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

/** The draft's statement, accepted for the member, with the window its passes read. */
type DraftRead = Readonly<{
  caller: LangWatchQLRunCaller;
  plan: MonitorMatchPlan;
  /** What the passes read: a scoping window, or at batch level the period parameters. */
  bound: Readonly<{ window: LangWatchQLPassWindow } | { timeWindow: LangWatchQLTimeWindow }>;
  /** The window the member is shown as read. */
  shown: Readonly<{ fromMs: number; toMs: number }>;
}>;

/** A batch draft with no schedule yet reads its latest closed day (ADR-261). */
const DRAFT_BATCH_SCHEDULE: MonitorSchedule = { cron: "0 0 * * *", timezone: "UTC" };

/** The listed traces, and those whose texts alone are past the page's bytes ceiling. */
type MatchedTraces = OnlineEvaluationTestPreview & Readonly<{ tooLarge: ReadonlySet<string> }>;

/** A conversation-level draft, or a batch one over the conversations view, keys by conversation. */
function readsByConversation({ level, query }: { level: Draft["level"]; query: string }): boolean {
  return level === "conversation" || (level === "batch" && readsConversationsView(query));
}

/**
 * Runs an unsaved online evaluation on a few recent traces (or conversations, ADR-260) its query
 * matches, as the member: keys pass, page pass, then the draft evaluator on each. Nothing is
 * reported, no cap counts it, each priced call is an EVALUATION_TEST cost row. ADR-244.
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
   * The traces (at conversation level, conversations by their latest trace) a test would run on,
   * with their variables: the test's reads alone, under the same flag, refusals and deadline.
   * No judge runs and no cost is written.
   */
  async preview({
    input,
    by,
  }: {
    input: OnlineEvaluationTestPreviewInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestPreview> {
    const { projectId, level, query, schedule, limit } = input;
    const signal = AbortSignal.timeout(this.deadlineMs());
    const { window, traces, hasMore } = await this.matched({
      projectId,
      level,
      query,
      schedule,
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
    const { projectId, draft, limit, traceIds, conversationIds } = input;
    const signal = AbortSignal.timeout(this.deadlineMs());
    const matched = await this.matched({
      projectId,
      level: draft.level,
      query: draft.query,
      schedule: draft.schedule,
      limit,
      ...(traceIds === undefined ? {} : { traceIds }),
      ...(traceIds === undefined || conversationIds === undefined ? {} : { conversationIds }),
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
    conversationIds: wantedConversations,
    schedule,
    userId,
    signal,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    schedule?: Draft["schedule"];
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    userId: string;
    signal: AbortSignal;
  }): Promise<MatchedTraces> {
    const deadlineMs = this.deadlineMs();
    const bounded = <T>(read: Promise<T>) => beforeDeadline({ read, signal, deadlineMs });
    if (!(await bounded(this.deps.flag.isOn(projectId)))) {
      throw new OnlineEvaluationTestUnavailableError();
    }
    const read = await bounded(this.readOf({ projectId, level, query, schedule, userId }));
    const sql = query;
    const matched =
      wanted === undefined
        ? await bounded(
            this.matchedTraceIds({
              read,
              sql,
              want: limit + 1,
              signal,
              byConversation: readsByConversation({ level, query }),
            }),
          )
        : { ids: [...new Set(wanted)], more: false, conversations: new Map<string, string>() };
    const traceIds = wanted === undefined ? matched.ids.slice(0, limit) : matched.ids;
    const window = { from: isoOf(read.shown.fromMs), to: isoOf(read.shown.toMs) };
    const hasMore = matched.ids.length > traceIds.length || matched.more;
    if (traceIds.length === 0) return { window, traces: [], hasMore, tooLarge: new Set() };

    const byTrace = new Map<string, Record<string, unknown>>();
    // A cut page leaves out rows that still match: read those ids again until a page is complete.
    // Ids no read brings back are too large to read alone, and are answered as that, not dropped.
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
          ...draftPageConversationIdsOf({
            level,
            wanted: wantedConversations,
            traceIds: pending,
            conversations: matched.conversations,
          }),
          ...read.bound,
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
    const traces = kept.map((traceId) => {
      const conversationId = matched.conversations.get(traceId);
      return {
        traceId,
        ...(conversationId === undefined ? {} : { conversationId }),
        variables: draftVariablesOf({ row: byTrace.get(traceId), plan: read.plan }),
      };
    });
    return { window, traces, hasMore, tooLarge };
  }

  /**
   * Up to `want` distinct matched traces. Keys come in trace order, so when the statement repeats
   * a trace's row the read goes on after the last key, for a few pages; `more` if rows were left.
   * At conversation level the keys also carry each trace's conversation, for the page pass.
   */
  private async matchedTraceIds({
    read,
    sql,
    want,
    signal,
    byConversation,
  }: {
    read: DraftRead;
    sql: string;
    want: number;
    signal: AbortSignal;
    byConversation: boolean;
  }): Promise<{ ids: string[]; more: boolean; conversations: Map<string, string> }> {
    const ids: string[] = [];
    const conversations = new Map<string, string>();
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
          keyColumns: byConversation ? [DRAFT_CONVERSATION_KEY] : [],
          limit: want,
          ...(after === undefined ? {} : { after: { traceId: after, spanId: null } }),
        },
        ...read.bound,
      });
      const pageIds = draftTraceIdsOf(keys.rows);
      ids.push(...pageIds.filter((id) => !ids.includes(id)));
      for (const [traceId, conversation] of draftConversationsOf(keys.rows)) {
        conversations.set(traceId, conversation);
      }
      if (keys.rows.length < want || ids.length >= want) {
        return { ids, more: false, conversations };
      }
      after = pageIds.at(-1);
    }
    return { ids, more: true, conversations };
  }

  /** Describes the draft and refuses one that cannot be tested, before any trace is read. */
  private async readOf({
    projectId,
    level,
    query,
    schedule,
    userId,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    schedule: Draft["schedule"];
    userId: string;
  }): Promise<DraftRead> {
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
    const nowMs = this.now();
    if (level === "batch") {
      const parsed = monitorScheduleSchema.safeParse(schedule);
      const period = getLatestClosedBatchWindow({
        schedule: parsed.success ? parsed.data : DRAFT_BATCH_SCHEDULE,
        nowMs,
      });
      return {
        caller,
        plan: described.matchPlan,
        bound: { timeWindow: batchTimeWindowOf(period) },
        shown: { fromMs: period.startMs, toMs: period.endMs },
      };
    }
    const fromMs = nowMs - DRAFT_TEST_WINDOW_MS;
    return {
      caller,
      plan: described.matchPlan,
      bound: { window: { fromMs } },
      shown: { fromMs, toMs: nowMs },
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
    // A query engine's result is the row's own column: no evaluator call, no cost (ADR-247).
    if (isQueryEngine(draft.engine))
      return deterministicResultOf({ engine: draft.engine, variables });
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
        void recordDraftTestCost({
          costs: this.deps.costs,
          projectId,
          draft,
          userId,
          traceId,
          result,
        });
        return result;
      })
      .catch((error: unknown) => failedRun({ projectId, traceId, error }));
    return Promise.race([run, outOfTimeWhen(signal)]);
  }

  private deadlineMs(): number {
    return this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
