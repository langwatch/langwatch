import type {
  OnlineEvaluationTestInput,
  OnlineEvaluationTestPreview,
  OnlineEvaluationTestPreviewInput,
  OnlineEvaluationTestResult,
  OnlineEvaluationTestTrace,
  OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { nowEpochMs, Temporal } from "@langwatch/time";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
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
import {
  isTopicClusteringEngine,
  TOPIC_MODEL_FEATURES,
} from "../../../rules/evaluation-topic-clustering.rules.ts";
import {
  checkCallsNoModel,
  judgeModelOf,
  stopEndOf,
} from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import type { EvaluationDraftExamplesService } from "./evaluation-draft-examples.service.ts";
import { beforeDeadline } from "./evaluation-draft-test-deadline.service.ts";
import { judgeDraftTrace } from "./evaluation-draft-test-judge.service.ts";
import { groupDraftTopics } from "./evaluation-draft-test-topics.service.ts";
import {
  EvaluationDraftTraceReadService,
  type EvaluationDraftTraceReadDeps,
} from "./evaluation-draft-trace-read.service.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";
import type { EvaluationStoredVerdictService } from "./evaluation-stored-verdict.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

type Draft = OnlineEvaluationTestInput["draft"];

/** The budgets are read beside the judging; past this the verdicts are answered without them. */
const BUDGETS_TIMEOUT_MS = 3_000;

/** Paid verdicts are answered without the stored ones when those take longer than this. */
const STORED_TIMEOUT_MS = 5_000;

type EvaluationDraftTestDeps = EvaluationDraftTraceReadDeps &
  Readonly<{
    runner: Pick<EvaluationVerdictRunService, "runDraft">;
    costs: Pick<EvaluationCostService, "recordEntry">;
    /** The corrected examples the judge under test reads. */
    examples: Pick<EvaluationDraftExamplesService, "taught">;
    /** The verdicts the saved evaluation being edited already stored. */
    stored: Pick<EvaluationStoredVerdictService, "savedEvaluation" | "compared">;
    /** Groups a topic clustering draft's window, keeping no topics (ADR-262). */
    topics: EvaluationTopics;
    /** Where the project's budgets stand, which a test runs past and an online run does not. */
    budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
    budgetsTimeoutMs?: number;
    storedTimeoutMs?: number;
    /** The project's models a topic clustering draft calls. */
    models: Pick<EvaluationModelCascadeService, "findModelToCall">;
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
    const { projectId, limit, window, traceIds, conversationIds, monitorId } = input;
    const { signal, bounded } = this.startDeadline();
    const draft = await bounded(this.deps.examples.taught({ projectId, draft: input.draft }));
    const asksBudgets = this.budgetStopOf({ projectId, draft });
    const judged = await this.run({
      projectId,
      draft,
      limit,
      ...(window === undefined ? {} : { window }),
      ...(traceIds === undefined ? {} : { traceIds }),
      ...(conversationIds === undefined ? {} : { conversationIds }),
      userId: by.id,
      signal,
    });
    const [budgetStop, traces] = await Promise.all([
      asksBudgets,
      this.comparedTraces({ projectId, monitorId, draft, traces: judged.traces }),
    ]);
    const result = { ...judged, traces, ...(budgetStop ? { budgetStop } : {}) };
    const protections = await this.deps.traces.resolveViewerProtections({
      projectId,
      userId: by.id,
    });
    return protections.canSeeCosts === true ? result : withoutCost(result);
  }

  /**
   * The judged traces beside the verdicts the saved evaluation's current version stored; as they
   * were judged for a new evaluation, for topics, or when the stored ones cannot be read.
   */
  private async comparedTraces({
    projectId,
    monitorId,
    draft,
    traces,
  }: {
    projectId: string;
    monitorId: string | undefined;
    draft: Draft;
    traces: OnlineEvaluationTestTrace[];
  }): Promise<OnlineEvaluationTestTrace[]> {
    if (monitorId === undefined || isTopicClusteringEngine(draft.engine)) return traces;
    const deadlineMs = this.deps.storedTimeoutMs ?? STORED_TIMEOUT_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    const read = this.deps.stored
      .savedEvaluation({ projectId, monitorId })
      .then((saved) => this.deps.stored.compared({ saved, draft, traces }));
    return beforeDeadline({ read, signal, deadlineMs }).catch(() => traces);
  }

  /** The spent budget that skips the draft's online runs; nothing when it cannot be read. */
  private async budgetStopOf({
    projectId,
    draft,
  }: {
    projectId: string;
    draft: Draft;
  }): Promise<OnlineEvaluationTestResult["budgetStop"]> {
    if (draft.engine?.kind === "query" || checkCallsNoModel(draft.evaluatorType)) return undefined;
    const deadlineMs = this.deps.budgetsTimeoutMs ?? BUDGETS_TIMEOUT_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    try {
      const read = this.spentBudgetOf({ projectId, draft });
      const stop = await beforeDeadline({ read, signal, deadlineMs });
      if (!stop) return undefined;
      const { name, resumesAt } = stop;
      return {
        name,
        resumesAt:
          resumesAt === null ? null : Temporal.Instant.fromEpochMilliseconds(resumesAt).toString(),
      };
    } catch {
      return undefined;
    }
  }

  /** Of the budgets an online run of the draft falls under, the spent one that lasts longest. */
  private async spentBudgetOf({ projectId, draft }: { projectId: string; draft: Draft }) {
    const checks = await Promise.all(
      (await this.modelsOf({ projectId, draft })).map((model) =>
        this.deps.budgets.checkOnlineEvaluationBudget({
          projectId,
          onlineEvaluationId: "",
          dailyCapUsd: null,
          ...(model === undefined ? {} : { model }),
        }),
      ),
    );
    const [longest] = checks
      .flatMap((check) => {
        if (check.decision !== "stop" || check.stop.budget.kind !== "budget") return [];
        return [{ name: check.stop.budget.name, resumesAt: check.stop.resumesAt }];
      })
      .toSorted((left, right) => stopEndOf(right) - stopEndOf(left));
    return longest;
  }

  /** The draft's judge model, or both models of a grouping; undefined for one not known. */
  private async modelsOf({
    projectId,
    draft,
  }: {
    projectId: string;
    draft: Draft;
  }): Promise<(string | undefined)[]> {
    if (!isTopicClusteringEngine(draft.engine)) return [judgeModelOf(draft.settings).model];
    const models = await Promise.all(
      Object.values(TOPIC_MODEL_FEATURES).map((featureKey) =>
        this.deps.models.findModelToCall({ projectId, featureKey }),
      ),
    );
    return [...new Set(models.map((model) => model ?? undefined))];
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
  }: {
    projectId: string;
    draft: Draft;
    limit: number;
    traceIds?: readonly string[];
    conversationIds?: readonly string[];
    window?: OnlineEvaluationTestWindow;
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
          const startedAt = nowEpochMs();
          const result = await this.resultOf({ projectId, draft, userId, signal, input, tooLarge });
          const isCalled = result !== TOO_LARGE && result !== OUT_OF_TIME;
          const durationMs = isCalled ? nowEpochMs() - startedAt : undefined;
          return draftTestTraceOf({ ...input, result, durationMs });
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
    input: DraftTestTraceInput;
    tooLarge: ReadonlySet<string>;
  }): Promise<SingleEvaluationResult> {
    if (tooLarge.has(input.traceId)) return TOO_LARGE;
    if (signal.aborted) return OUT_OF_TIME;
    return judgeDraftTrace({ deps: this.deps, projectId, draft, userId, signal, input });
  }

  private deadlineMs(): number {
    return this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
  }
}
