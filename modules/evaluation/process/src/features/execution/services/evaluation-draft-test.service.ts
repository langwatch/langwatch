import { type AnalyticsApi, type LangWatchQLRunCaller } from "@langwatch/analytics-contract";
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
  type MonitorApi,
  type MonitorMatchPlan,
} from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import { callFreeDraftResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { evaluatorDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import {
  DRAFT_TEST_CONCURRENCY,
  DRAFT_TEST_DEADLINE_MS,
  DRAFT_TEST_KEY_PAGES,
  DRAFT_TOPIC_TEST_TRACES,
  DRAFT_TEST_WINDOW_MS,
  draftTestIssues,
  draftTestTraceOf,
  type DraftTestTraceInput,
  draftTraceIdsOf,
  newestReadStartsOf,
  draftVariablesOf,
  OUT_OF_TIME,
  TIMED_OUT,
  TOO_LARGE,
  DRAFT_CONVERSATION_KEY,
  draftBatchReadOf,
  draftBatchScheduleOf,
  draftPageConversationIdsOf,
  draftReadsByConversation,
  type DraftReadBounds,
  draftConversationsOf,
  withoutCost,
} from "../../../rules/evaluation-draft-test.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { beforeDeadline, outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import { groupDraftTopics } from "./evaluation-draft-test-topics.service.ts";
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
  /** Groups a topic clustering draft's window, keeping no topics (ADR-262). */
  topics: EvaluationTopics;
  /** Whether the member holds `cost:view`, through the same protections trace reads use. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
  now?: () => number;
  deadlineMs?: number;
}>;

/** The draft's statement, accepted for the member, with the window its passes read. */
type DraftRead = Readonly<{
  caller: LangWatchQLRunCaller;
  plan: MonitorMatchPlan;
}> &
  DraftReadBounds;

/** The listed traces, and those whose texts alone are past the page's bytes ceiling. */
type MatchedTraces = OnlineEvaluationTestPreview & Readonly<{ tooLarge: ReadonlySet<string> }>;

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
    const { projectId, draft, limit, traceIds, conversationIds } = input;
    const result = await this.run({
      projectId,
      draft,
      limit,
      ...(traceIds === undefined ? {} : { traceIds }),
      ...(conversationIds === undefined ? {} : { conversationIds }),
      userId: by.id,
    });
    const protections = await this.deps.traces.resolveViewerProtections({
      projectId,
      userId: by.id,
    });
    return protections.canSeeCosts === true ? result : withoutCost(result);
  }

  /**
   * The draft judged on the latest `limit` traces (conversations, at conversation level) its query
   * matched over the last `windowMs`, whatever its level or schedule: a backtest's read. Costs come
   * back as written; the caller hides them from a member without `cost:view`.
   */
  async judgeWindow({
    projectId,
    draft,
    windowMs,
    limit,
    by,
  }: {
    projectId: string;
    draft: Draft;
    windowMs: number;
    limit: number;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestResult> {
    return this.run({ projectId, draft, limit, windowMs, userId: by.id });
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
    projectId,
    draft,
    limit,
    traceIds,
    conversationIds,
    windowMs,
    userId,
  }: {
    projectId: string;
    draft: Draft;
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    windowMs?: number;
    userId: string;
  }): Promise<OnlineEvaluationTestResult> {
    const by = { id: userId };
    const signal = AbortSignal.timeout(this.deadlineMs());
    // Topics are found over a window, so a topic clustering draft reads it whole, never a few rows.
    const isTopics = draft.level === "batch" && isTopicClusteringEngine(draft.engine);
    const named = isTopics ? undefined : traceIds;
    const matched = await this.matched({
      projectId,
      level: draft.level,
      query: draft.query,
      schedule: draft.schedule,
      limit: isTopics ? DRAFT_TOPIC_TEST_TRACES : limit,
      ...(named === undefined ? {} : { traceIds: named }),
      ...(named === undefined || conversationIds === undefined ? {} : { conversationIds }),
      ...(windowMs === undefined ? {} : { windowMs }),
      userId: by.id,
      signal,
    });
    const { window, hasMore } = matched;
    if (matched.traces.length === 0) {
      return { window, traces: [], hasMore, totalCostUsd: 0, hasLateCosts: false };
    }
    const grouped = isTopics
      ? await groupDraftTopics({
          topics: this.deps.topics,
          costs: this.deps.costs,
          projectId,
          draft,
          userId: by.id,
          signal,
          inputs: matched.traces,
          tooLarge: matched.tooLarge,
        })
      : undefined;
    const judged =
      grouped?.traces ??
      (await this.judgeAll({
        projectId,
        draft,
        userId: by.id,
        signal,
        inputs: matched.traces,
        tooLarge: matched.tooLarge,
      }));
    // Run on one listed row, a topic draft still groups the window and answers for that row.
    const wanted = isTopics && traceIds !== undefined ? new Set(traceIds) : undefined;
    const traces = wanted ? judged.filter((trace) => wanted.has(trace.traceId)) : judged;
    const totalCostUsd =
      grouped?.costUsd ?? judged.reduce((sum, trace) => sum + (trace.costUsd ?? 0), 0);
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
    windowMs,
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
    /** A backtest's window in place of the level's own: the last 7 days, or a batch's period. */
    windowMs?: number;
    userId: string;
    signal: AbortSignal;
  }): Promise<MatchedTraces> {
    const deadlineMs = this.deadlineMs();
    const bounded = <T>(read: Promise<T>) => beforeDeadline({ read, signal, deadlineMs });
    if (!(await bounded(this.deps.flag.isOn(projectId)))) {
      throw new OnlineEvaluationTestUnavailableError();
    }
    const read = await bounded(
      this.readOf({ projectId, level, query, schedule, windowMs, userId }),
    );
    const sql = query;
    const matched =
      wanted === undefined
        ? await bounded(
            this.pickedTraceIds({
              read,
              sql,
              want: limit + 1,
              signal,
              byConversation: draftReadsByConversation({ level, query }),
              isNewestFirst: windowMs !== undefined,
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

  /** The traces a run reads: a backtest's are the newest, a test's any the query matched. */
  private pickedTraceIds({
    isNewestFirst,
    ...pick
  }: Parameters<EvaluationDraftTestService["matchedTraceIds"]>[0] & { isNewestFirst: boolean }) {
    return isNewestFirst ? this.newestTraceIds(pick) : this.matchedTraceIds(pick);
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

  /**
   * The newest `want` matched traces, a backtest's read: the last day first, then the whole window
   * when it held too few, so a busy project never orders its whole window.
   */
  private async newestTraceIds({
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
    let rows: readonly Record<string, unknown>[] = [];
    for (const newestSinceMs of newestReadStartsOf(read.shown)) {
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
          newestSinceMs,
        },
        ...read.bound,
      });
      rows = keys.rows;
      if (rows.length >= want) break;
    }
    const conversations = new Map(draftConversationsOf(rows));
    return { ids: draftTraceIdsOf(rows), more: false, conversations };
  }

  /** Describes the draft and refuses one that cannot be tested, before any trace is read. */
  private async readOf({
    projectId,
    level,
    query,
    schedule,
    windowMs,
    userId,
  }: {
    projectId: string;
    level: Draft["level"];
    query: string;
    schedule: Draft["schedule"];
    windowMs?: number | undefined;
    userId: string;
  }): Promise<DraftRead> {
    const batchSchedule = level === "batch" ? draftBatchScheduleOf(schedule) : undefined;
    const described = await this.deps.monitors.describeQuery({
      projectId,
      level,
      query,
      ...(batchSchedule ? { schedule: batchSchedule } : {}),
    });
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
    if (batchSchedule) {
      const bounds = draftBatchReadOf({ schedule: batchSchedule, nowMs, windowMs });
      return { caller, plan: described.matchPlan, ...bounds };
    }
    const fromMs = nowMs - (windowMs ?? DRAFT_TEST_WINDOW_MS);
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
    inputs: readonly DraftTestTraceInput[];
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
    const callFree = callFreeDraftResultOf({ engine: draft.engine, variables });
    if (callFree.kind === "answered") return callFree.result;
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
