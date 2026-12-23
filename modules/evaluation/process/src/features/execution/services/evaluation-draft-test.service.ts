import type {
  OnlineEvaluationTestInput,
  OnlineEvaluationTestPreview,
  OnlineEvaluationTestPreviewInput,
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import { callFreeDraftResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { evaluatorDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import {
  DRAFT_TEST_CONCURRENCY,
  DRAFT_TEST_DEADLINE_MS,
  DRAFT_TOPIC_TEST_TRACES,
  draftTestTraceOf,
  type DraftTestTraceInput,
  OUT_OF_TIME,
  TIMED_OUT,
  TOO_LARGE,
  withoutCost,
} from "../../../rules/evaluation-draft-test.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { beforeDeadline, outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import { groupDraftTopics } from "./evaluation-draft-test-topics.service.ts";
import {
  EvaluationDraftTraceReadService,
  type EvaluationDraftTraceReadDeps,
} from "./evaluation-draft-trace-read.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

type Draft = OnlineEvaluationTestInput["draft"];

type EvaluationDraftTestDeps = EvaluationDraftTraceReadDeps &
  Readonly<{
    runner: Pick<EvaluationVerdictRunService, "runDraft">;
    costs: Pick<EvaluationCostService, "recordEntry">;
    /** Groups a topic clustering draft's window, keeping no topics (ADR-262). */
    topics: EvaluationTopics;
    /** Whether the member holds `cost:view`, through the same protections trace reads use. */
    traces: Pick<TraceApi, "resolveViewerProtections">;
  }>;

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

  private readonly reads: EvaluationDraftTraceReadService;

  private constructor(private readonly deps: EvaluationDraftTestDeps) {
    this.reads = EvaluationDraftTraceReadService.create(deps);
  }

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
    signal,
  }: {
    projectId: string;
    draft: Draft;
    windowMs: number;
    limit: number;
    by: Readonly<{ id: string }>;
    /** The deadline of `startDeadline`, already running for the caller's own reads. */
    signal: AbortSignal;
  }): Promise<OnlineEvaluationTestResult> {
    return this.run({ projectId, draft, limit, windowMs, userId: by.id, signal });
  }

  /** The one deadline a request has, and a guard that refuses a read once it passes. */
  startDeadline(): { signal: AbortSignal; bounded: <T>(read: Promise<T>) => Promise<T> } {
    const deadlineMs = this.deadlineMs();
    const signal = AbortSignal.timeout(deadlineMs);
    return { signal, bounded: (read) => beforeDeadline({ read, signal, deadlineMs }) };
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
    const { window, traces, hasMore } = await this.reads.read({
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
    signal = AbortSignal.timeout(this.deadlineMs()),
  }: {
    projectId: string;
    draft: Draft;
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    windowMs?: number;
    userId: string;
    signal?: AbortSignal;
  }): Promise<OnlineEvaluationTestResult> {
    const by = { id: userId };
    // Topics are found over a window, so a topic clustering draft reads it whole, never a few rows.
    const isTopics = draft.level === "batch" && isTopicClusteringEngine(draft.engine);
    const named = isTopics ? undefined : traceIds;
    const matched = await this.reads.read({
      projectId,
      level: draft.level,
      query: draft.query,
      schedule: draft.schedule,
      limit: isTopics ? DRAFT_TOPIC_TEST_TRACES : limit,
      ...(named === undefined ? {} : { traceIds: named }),
      ...(isTopics && traceIds !== undefined ? { sampleIncludes: traceIds } : {}),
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
}
