/**
 * Judges some of yesterday's results of an online evaluation again with a stronger model, and keeps
 * whether the answers are the same. It writes no result, event or cost row; the call's spend names
 * the evaluation, so it counts toward the daily cap (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-daily-checks.feature
 */
import {
  deriveVerdictPassed,
  type EvaluationExecutionResult,
  REJUDGE_RESULTS_PER_DAY,
  type ReviewBatchItem,
} from "@langwatch/evaluation-contract";
import { isJudgeEngine, judgeEngineOnSettings } from "@langwatch/evaluator-contract";
import { isInstantEvalJudgedModelId } from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import type {
  AuditAgreement,
  EvaluationDailyCheckRepository,
  RejudgeNote,
} from "../../../repositories/evaluation-daily-check.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import type { BackfillTarget } from "../../../rules/evaluation-backfill.rules.ts";
import { storedAgreementOf } from "../../../rules/evaluation-backtest.rules.ts";
import {
  dayBefore,
  REJUDGE_ERROR_MAX,
  REJUDGE_MAX_FAILURES,
  REJUDGE_TIME_LIMIT_MS,
  rejudgeEligibilityOf,
} from "../../../rules/evaluation-daily-check.rules.ts";
import { judgedInputsOf } from "../../../rules/evaluation-dependent.rules.ts";
import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import { stableVariablesOf } from "../../../rules/evaluation-prompt-cache.rules.ts";
import { costUsdColumn } from "../../../rules/evaluation-result-columns.rules.ts";
import { onlineEvaluationSpendReferenceOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationErasedTraceService } from "../../../services/evaluation-erased-trace.service.ts";
import type {
  BackfillMatch,
  EvaluationBackfillPageService,
} from "../../backfill/services/evaluation-backfill-page.service.ts";
import type {
  EvaluationExecutionPreparationService,
  PreparedEvaluation,
} from "../../execution/services/evaluation-execution-preparation.service.ts";
import type { EvaluationExecutionService } from "../../execution/services/evaluation-execution.service.ts";
import type { EvaluationRejudgePlanService } from "./evaluation-rejudge-plan.service.ts";

const logger = createLogger("langwatch:evaluation:rejudge");

type EvaluationRejudgeDeps = Readonly<{
  checks: Pick<
    EvaluationDailyCheckRepository,
    | "isRejudgeOn"
    | "findCheckedMonitorIds"
    | "findAuditedIds"
    | "saveAuditResult"
    | "deleteAuditResultsOfTraces"
    | "saveCheck"
  >;
  plan: Pick<EvaluationRejudgePlanService, "findStrongerModels">;
  results: Pick<OnlineEvaluationResultsRepository, "findReviewSample">;
  traces: Pick<TraceApi, "findSummary">;
  pages: Pick<EvaluationBackfillPageService, "openReads" | "matchesOf">;
  preparation: Pick<EvaluationExecutionPreparationService, "prepare">;
  execution: Pick<EvaluationExecutionService, "execute">;
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  erasedTraces: Pick<EvaluationErasedTraceService, "isConfirmedErased">;
  now?: () => number;
}>;

type Tally = Readonly<{ compared: number; agreed: number; note: RejudgeNote | null }>;

type Work = Readonly<{
  target: BackfillTarget;
  isCategory: boolean;
  model: string;
  day: string;
}>;

type Answer = Readonly<{
  agreement: AuditAgreement;
  passed: boolean | null;
  label: string | null;
  error: string | null;
  costUsd: number | null;
}>;

const NOTHING = { compared: 0, agreed: 0 };

export class EvaluationRejudgeService {
  static create(deps: EvaluationRejudgeDeps): EvaluationRejudgeService {
    return new EvaluationRejudgeService(deps);
  }

  private constructor(private readonly deps: EvaluationRejudgeDeps) {}

  /** The day's judging again where a member switched it on, once; a failure ends it for the day. */
  async run({ monitor, day }: { monitor: MonitorWithEvaluator; day: string }): Promise<void> {
    const { projectId, id: monitorId } = monitor;
    const eligibility = rejudgeEligibilityOf(monitor);
    if (eligibility.kind === "not_offered") return;
    if (!(await this.deps.checks.isRejudgeOn({ projectId, monitorId }))) return;
    const done = await this.deps.checks.findCheckedMonitorIds({
      monitorIds: [monitorId],
      kind: "rejudge",
      day,
    });
    if (done.length > 0) return;
    const { target, isCategory } = eligibility;
    const tally = await this.judgeSample({ target, isCategory, day });
    await this.deps.checks.saveCheck({
      projectId,
      monitorId,
      kind: "rejudge",
      day,
      evaluatorVersion: monitor.evaluator?.version ?? null,
      ...tally,
      createdAtMs: this.now(),
    });
  }

  private async judgeSample({ target, isCategory, day }: Omit<Work, "model">): Promise<Tally> {
    const { projectId, id: monitorId } = target.monitor;
    try {
      const [model] = await this.deps.plan.findStrongerModels(target.monitor);
      if (!model) return { ...NOTHING, note: "no_model" };
      const items = await this.sampleOf({ target, day });
      if (items.length === 0) return { ...NOTHING, note: "no_results" };
      return await this.judgeEach({ work: { target, isCategory, model, day }, items });
    } catch (error) {
      logger.warn({ projectId, monitorId, day, error }, "Results could not be judged again today");
      return { ...NOTHING, note: "errors" };
    }
  }

  /** The same results on every read of the day, without the ones judged again already. */
  private async sampleOf({
    target: { monitor },
    day,
  }: Pick<Work, "target" | "day">): Promise<ReviewBatchItem[]> {
    const { projectId, id: monitorId } = monitor;
    const items = await this.deps.results.findReviewSample({
      tenantId: projectId,
      monitorId,
      ...dayBefore(day),
      limit: REJUDGE_RESULTS_PER_DAY,
      version: monitor.evaluator?.version ?? null,
      seed: day,
    });
    const audited = await this.deps.checks.findAuditedIds({
      projectId,
      evaluationIds: items.map((item) => item.evaluationId),
    });
    return items.filter((item) => !audited.includes(item.evaluationId));
  }

  /** One call at a time, each only while it is switched on and the cap and budgets have room. */
  private async judgeEach({
    work,
    items,
  }: {
    work: Work;
    items: readonly ReviewBatchItem[];
  }): Promise<Tally> {
    const { projectId, id: monitorId } = work.target.monitor;
    const endsAt = this.now() + REJUDGE_TIME_LIMIT_MS;
    const matches = await this.matchesOf({ target: work.target, items });
    const answers: Answer[] = [];
    for (const item of items) {
      const match = matches.get(item.traceId);
      if (!match) continue;
      if (hasGivenUp(answers) || this.now() >= endsAt) break;
      if (!(await this.deps.checks.isRejudgeOn({ projectId, monitorId }))) break;
      if (!(await this.mayCall(work))) return tallyOf({ answers, note: "budget" });
      const answer = await this.judge({ work, item, match });
      if (!answer) continue;
      answers.push(...(await this.kept({ work, item, answer })));
    }
    return tallyOf({ answers, note: hasGivenUp(answers) ? "errors" : null });
  }

  /** What each trace gives the judge, by trace; a trace that no longer reads is left out. */
  private async matchesOf({
    target,
    items,
  }: {
    target: BackfillTarget;
    items: readonly ReviewBatchItem[];
  }): Promise<Map<string, BackfillMatch>> {
    const { projectId } = target.monitor;
    const traceIds = [...new Set(items.map((item) => item.traceId))];
    const summaries = await Promise.all(
      traceIds.map((traceId) => this.deps.traces.findSummary({ projectId, traceId })),
    );
    const traces = summaries.flatMap((summary, index) => {
      const traceId = traceIds[index];
      if (!summary || !traceId) return [];
      const { occurredAt } = summary;
      return [{ traceId, occurredAt, conversationId: null, isBlockedWithoutOutput: false }];
    });
    const reads = this.deps.pages.openReads({ projectId, budget: "backfill" });
    const matches = await this.deps.pages.matchesOf({ target, traces, reads });
    return new Map(matches.map((match) => [match.trace.traceId, match]));
  }

  private async mayCall({ target: { monitor }, model }: Work): Promise<boolean> {
    const { decision } = await this.deps.budgets.checkOnlineEvaluationBudget({
      projectId: monitor.projectId,
      onlineEvaluationId: monitor.id,
      dailyCapUsd: monitor.dailyCapUsd ?? null,
      model,
      isFresh: true,
    });
    return decision === "allow";
  }

  /** The stronger model's answer; undefined where the evaluation no longer judges the trace. */
  private async judge({
    work,
    item,
    match,
  }: {
    work: Work;
    item: ReviewBatchItem;
    match: BackfillMatch;
  }): Promise<Answer | undefined> {
    const { monitor } = work.target;
    try {
      const prepared = await this.deps.preparation.prepare({
        tenantId: monitor.projectId,
        traceId: item.traceId,
        evaluationId: item.evaluationId,
        evaluatorId: monitor.id,
        evaluatorType: monitor.checkType,
        evaluatorName: monitor.evaluator?.name ?? monitor.name,
        isGuardrail: false,
        occurredAt: match.trace.occurredAt,
        microbatch: match.match,
        // Read as a backfilled trace: at this revision, with no conversation or arrival rules.
        backfill: { id: `rejudge:${work.day}`, monitorRevision: monitor.updatedAt.getTime() },
      });
      if (prepared.kind !== "ready") return undefined;
      const result = await this.askAgain({ work, item, prepared: prepared.value });
      return result && answerOf({ result, item, isCategory: work.isCategory });
    } catch (error) {
      return failed(error instanceof Error ? error.message : "The model did not answer");
    }
  }

  /** The judge's own run with only its model changed. */
  private async askAgain({
    work: { model },
    item,
    prepared,
  }: {
    work: Work;
    item: ReviewBatchItem;
    prepared: PreparedEvaluation;
  }): Promise<EvaluationExecutionResult | undefined> {
    const { monitor, evaluatorType, variables } = prepared;
    if (!prepared.engine || !isJudgeEngine(prepared.engine)) return undefined;
    const settings = { ...(prepared.savedSettings ?? prepared.settings), model };
    // A live LLM judge is also sent the query's system prompts, named by its prompt or not.
    const promptCache =
      prepared.engine.kind === "llm_judge"
        ? { stableVariables: stableVariablesOf(monitor.matchPlan) }
        : undefined;
    // Reading the budget and the trace takes time, and a member may have switched it off since.
    const { projectId, id: monitorId } = monitor;
    if (!(await this.deps.checks.isRejudgeOn({ projectId, monitorId }))) return undefined;
    const engine = judgeEngineOnSettings({
      engine: prepared.engine,
      settings,
      isDecisionModel: isInstantEvalJudgedModelId,
    });
    const result = await this.deps.execution.execute({
      projectId: monitor.projectId,
      traceId: item.traceId,
      evaluatorType,
      settings,
      mappings: monitor.mappings ?? null,
      level: "trace",
      idempotencyKey: `${monitor.projectId}:${item.evaluationId}:rejudge`,
      ...judgedInputsOf({ variables, dependency: undefined }),
      monitor: { id: monitor.id, isGuardrail: false, engine, promptCache, queued: true },
      // No backfill id here: this spend counts toward the evaluation's daily cap.
      onlineEvaluation: onlineEvaluationSpendReferenceOf({ monitor, data: {} }),
    });
    return failOnApplied({ engine, result });
  }

  /**
   * Kept before the next call, so a run that starts again pays only for a call it had not kept.
   * An answer that cannot be shown to be of a kept trace is not stored, and counts as failed.
   */
  private async kept({
    work,
    item,
    answer,
  }: {
    work: Work;
    item: ReviewBatchItem;
    answer: Answer;
  }): Promise<Answer[]> {
    const { projectId, id: monitorId } = work.target.monitor;
    const { evaluationId, traceId } = item;
    try {
      return (await this.keep({ work, item, answer })) ? [answer] : [];
    } catch (error) {
      logger.warn(
        { projectId, monitorId, evaluationId, traceId, error },
        "An answer of judging again could not be kept",
      );
      return [failed("The answer could not be kept")];
    }
  }

  /** Whether it was kept: an answer on a trace deleted forever is not (ADR-217 §9). */
  private async keep({
    work: { target, model, day },
    item: { evaluationId, traceId },
    answer,
  }: {
    work: Work;
    item: ReviewBatchItem;
    answer: Answer;
  }): Promise<boolean> {
    const { projectId, id: monitorId, evaluator } = target.monitor;
    const trace = { tenantId: projectId, traceId };
    if (await this.deps.erasedTraces.isConfirmedErased(trace)) return false;
    await this.deps.checks.saveAuditResult({
      projectId,
      monitorId,
      evaluationId,
      traceId,
      evaluatorVersion: evaluator?.version ?? null,
      model,
      day,
      ...answer,
      createdAtMs: this.now(),
    });
    // A deletion during the save has already passed this table, so it is asked once more.
    const isGone = await this.deps.erasedTraces.isConfirmedErased(trace).catch(() => true);
    if (isGone) {
      await this.deps.checks.deleteAuditResultsOfTraces({ projectId, traceIds: [traceId] });
    }
    return !isGone;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** Whether the last calls all failed: the model is not answering today. */
function hasGivenUp(answers: readonly Answer[]): boolean {
  const last = answers.slice(-REJUDGE_MAX_FAILURES);
  return last.length === REJUDGE_MAX_FAILURES && last.every(({ error }) => error !== null);
}

function tallyOf({
  answers,
  note,
}: {
  answers: readonly Answer[];
  note: RejudgeNote | null;
}): Tally {
  const compared = answers.filter(({ agreement }) => agreement !== "not_compared");
  const agreed = compared.filter(({ agreement }) => agreement === "agrees");
  return { compared: compared.length, agreed: agreed.length, note };
}

function failed(message: string): Answer {
  const error = message.slice(0, REJUDGE_ERROR_MAX);
  return { agreement: "not_compared", passed: null, label: null, error, costUsd: null };
}

function answerOf({
  result,
  item,
  isCategory,
}: {
  result: EvaluationExecutionResult;
  item: ReviewBatchItem;
  isCategory: boolean;
}): Answer {
  const { costUsd = null } = costUsdColumn(result.cost);
  if (result.status === "error") {
    return { ...failed(result.details ?? "The model did not answer"), costUsd };
  }
  const passed = deriveVerdictPassed(result) ?? null;
  const label = (result.status === "processed" && result.label) || null;
  const { status } = result;
  const agreement = storedAgreementOf({
    trace: { status, passed, label, score: null },
    previous: { status: "processed", passed: item.passed, label: item.label, score: null },
    isCategory,
  });
  return { agreement, passed, label, error: null, costUsd };
}
