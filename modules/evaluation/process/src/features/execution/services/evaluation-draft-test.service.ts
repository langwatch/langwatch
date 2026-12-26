import type {
  OnlineEvaluationTestInput,
  OnlineEvaluationTestPreview,
  OnlineEvaluationTestPreviewInput,
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
  OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type { BacktestRunHook } from "../../../rules/evaluation-backtest-run.rules.ts";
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
import type { EvaluationDraftBudgetService } from "./evaluation-draft-budget.service.ts";
import { beforeDeadline } from "./evaluation-draft-test-deadline.service.ts";
import { judgeDraftTrace } from "./evaluation-draft-test-judge.service.ts";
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
    /** Asked once the traces are read, before the first call. */
    budgets: Pick<EvaluationDraftBudgetService, "assertNotSpent">;
    /** Groups a topic clustering draft's window, keeping no topics (ADR-262). */
    topics: EvaluationTopics;
  }>;

function isTopicsDraft({ level, engine }: Draft): boolean {
  return level === "batch" && isTopicClusteringEngine(engine);
}

function costOf(judged: readonly OnlineEvaluationTestTrace[]): number {
  return judged.reduce((sum, trace) => sum + (trace.costUsd ?? 0), 0);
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
    const { projectId, draft, limit, window, traceIds, conversationIds } = input;
    const result = await this.run({
      projectId,
      draft,
      limit,
      ...(window === undefined ? {} : { window }),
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
   * matched in the window, or on the listed ones it names: a backtest's read. Costs come back as
   * written; the caller hides them from a member without `cost:view`.
   */
  async judgeWindow({
    by,
    ...run
  }: {
    projectId: string;
    draft: Draft;
    window: OnlineEvaluationTestWindow;
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    by: Readonly<{ id: string }>;
    /** The deadline of `startDeadline`, already running for the caller's own reads. */
    signal: AbortSignal;
    /** Set by a background run (ADR-284). */
    hook?: BacktestRunHook;
  }): Promise<OnlineEvaluationTestResult> {
    return this.run({ ...run, userId: by.id });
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
    const {
      projectId,
      level,
      query,
      schedule,
      preconditions,
      limit,
      mapped,
      window: asked,
    } = input;
    const signal = AbortSignal.timeout(this.deadlineMs());
    const {
      traces,
      tooLarge: _tooLarge,
      ...listing
    } = await this.reads.read({
      projectId,
      level,
      query,
      schedule,
      ...(preconditions === undefined ? {} : { preconditions }),
      limit,
      mapped,
      ...(asked === undefined ? {} : { window: asked }),
      userId: by.id,
      signal,
    });
    const listed = traces.map(({ mapped: _input, ...trace }) => trace);
    return { ...listing, traces: listed };
  }

  private async run({
    projectId,
    draft,
    limit,
    traceIds,
    conversationIds,
    window: asked,
    userId,
    signal = AbortSignal.timeout(this.deadlineMs()),
    hook,
  }: {
    projectId: string;
    draft: Draft;
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    window?: OnlineEvaluationTestWindow;
    userId: string;
    signal?: AbortSignal;
    hook?: BacktestRunHook;
  }): Promise<OnlineEvaluationTestResult> {
    const by = { id: userId };
    // Topics are found over a window, so a topic clustering draft reads it whole, never a few rows.
    const isTopics = isTopicsDraft(draft);
    const named = isTopics ? undefined : traceIds;
    const matched = await this.reads.read({
      projectId,
      level: draft.level,
      query: draft.query,
      schedule: draft.schedule,
      ...(draft.preconditions === undefined ? {} : { preconditions: draft.preconditions }),
      limit: isTopics ? DRAFT_TOPIC_TEST_TRACES : limit,
      mapped: draft.mappings === undefined ? undefined : { ...draft, mappings: draft.mappings },
      mediaFor: draft.evaluatorType,
      ...(named === undefined ? {} : { traceIds: named }),
      ...(isTopics && traceIds !== undefined ? { sampleIncludes: traceIds } : {}),
      ...(conversationIds === undefined ? {} : { conversationIds }),
      ...(asked === undefined ? {} : { window: asked }),
      userId: by.id,
      signal,
    });
    const { window, hasMore } = matched;
    if (matched.traces.length === 0) {
      return { window, traces: [], hasMore, totalCostUsd: 0, hasLateCosts: false };
    }
    await beforeDeadline({
      read: this.deps.budgets.assertNotSpent({ projectId, draft }),
      signal,
      deadlineMs: this.deadlineMs(),
    });
    await hook?.beforeCalls(matched.traces.map((trace) => trace.traceId));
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
        ...(hook === undefined ? {} : { costIdOf: hook.costIdOf }),
      }));
    // Run on one listed row, a topic draft still groups the window and answers for that row.
    const wanted = isTopics && traceIds !== undefined ? new Set(traceIds) : undefined;
    const traces = wanted ? judged.filter((trace) => wanted.has(trace.traceId)) : judged;
    const totalCostUsd = grouped?.costUsd ?? costOf(judged);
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
    costIdOf,
  }: {
    projectId: string;
    draft: Draft;
    userId: string;
    signal: AbortSignal;
    inputs: readonly DraftTestTraceInput[];
    tooLarge: ReadonlySet<string>;
    costIdOf?: BacktestRunHook["costIdOf"];
  }): Promise<OnlineEvaluationTestTrace[]> {
    const traces: OnlineEvaluationTestTrace[] = [];
    for (let start = 0; start < inputs.length; start += DRAFT_TEST_CONCURRENCY) {
      const batch = inputs.slice(start, start + DRAFT_TEST_CONCURRENCY);
      const judged = await Promise.all(
        batch.map(async (input) => {
          const result = await this.resultOf({
            projectId,
            draft,
            userId,
            signal,
            input,
            tooLarge,
            ...(costIdOf === undefined ? {} : { costIdOf }),
          });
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
    ...costs
  }: {
    projectId: string;
    draft: Draft;
    userId: string;
    signal: AbortSignal;
    input: DraftTestTraceInput;
    tooLarge: ReadonlySet<string>;
    costIdOf?: BacktestRunHook["costIdOf"];
  }): Promise<SingleEvaluationResult> {
    if (tooLarge.has(input.traceId)) return TOO_LARGE;
    if (signal.aborted) return OUT_OF_TIME;
    return judgeDraftTrace({
      deps: this.deps,
      projectId,
      draft,
      userId,
      signal,
      input,
      ...costs,
    });
  }

  private deadlineMs(): number {
    return this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
  }
}
