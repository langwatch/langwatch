/**
 * What the Review tab shows of the daily checks, and the member's switch for judging results again
 * with a stronger model (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-daily-checks.feature
 */
import {
  OnlineEvaluationsEditorNotEnabledError,
  REJUDGE_RESULTS_PER_DAY,
  type EvaluationChecks,
  type EvaluationRejudge,
  type EvaluationReviewsInput,
  type SetRejudgeInput,
} from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationDailyCheckRepository } from "../../../repositories/evaluation-daily-check.repository.ts";
import {
  isCheckedDaily,
  REJUDGE_AGREEMENT_DAYS,
  rejudgeEligibilityOf,
} from "../../../rules/evaluation-daily-check.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationRejudgePlanService } from "./evaluation-rejudge-plan.service.ts";

const DAY_MS = 86_400_000;

type By = Readonly<{ id: string }>;

type EvaluationChecksDeps = Readonly<{
  checks: Pick<
    EvaluationDailyCheckRepository,
    "findChecks" | "countAgreement" | "isRejudgeOn" | "switchRejudgeOn" | "switchRejudgeOff"
  >;
  plan: Pick<EvaluationRejudgePlanService, "findStrongerModels" | "costPerDayUsd">;
  monitors: Pick<MonitorApi, "getById">;
  traces: Pick<TraceApi, "resolveViewerProtections">;
  editorFlag: Pick<EvaluationEditorFlagService, "isOnStrictly">;
  now?: () => number;
}>;

export class EvaluationChecksService {
  static create(deps: EvaluationChecksDeps): EvaluationChecksService {
    return new EvaluationChecksService(deps);
  }

  private constructor(private readonly deps: EvaluationChecksDeps) {}

  async getChecks(
    { projectId, monitorId }: EvaluationReviewsInput,
    by: By,
  ): Promise<EvaluationChecks> {
    const monitor = await this.monitorOf({ projectId, monitorId });
    const [[thumbs], rejudge] = await Promise.all([
      this.deps.checks.findChecks({ projectId, monitorId, kind: "thumbs", limit: 1 }),
      this.rejudgeOf({ monitor, by }),
    ]);
    return {
      isChecked: isCheckedDaily(monitor),
      thumbs: thumbs ? { day: thumbs.day, compared: thumbs.compared, agreed: thumbs.agreed } : null,
      rejudge,
    };
  }

  /** Answers where it stands after: without a stronger model or its cost in view, it stays off. */
  async setRejudge(
    { projectId, monitorId, isOn }: SetRejudgeInput,
    by: By,
  ): Promise<EvaluationChecks> {
    const key = { projectId, monitorId };
    const monitor = await this.monitorOf(key);
    if (!isOn) {
      await this.deps.checks.switchRejudgeOff(key);
    } else if (rejudgeEligibilityOf(monitor).kind === "eligible") {
      const [model] = await this.deps.plan.findStrongerModels(monitor);
      const nowMs = this.now();
      if (model && (await this.costFor({ monitor, model, by, nowMs })) !== null) {
        await this.deps.checks.switchRejudgeOn({ ...key, userId: by.id, nowMs });
      }
    }
    return this.getChecks(key, by);
  }

  /** Null where the evaluation's answers cannot be judged again. */
  private async rejudgeOf({
    monitor,
    by,
  }: {
    monitor: MonitorWithEvaluator;
    by: By;
  }): Promise<EvaluationRejudge | null> {
    if (rejudgeEligibilityOf(monitor).kind === "not_offered") return null;
    const { projectId, id: monitorId, evaluator } = monitor;
    const key = { projectId, monitorId };
    const nowMs = this.now();
    const [isOn, [last], agreement, [model]] = await Promise.all([
      this.deps.checks.isRejudgeOn(key),
      this.deps.checks.findChecks({ ...key, kind: "rejudge", limit: 1 }),
      this.deps.checks.countAgreement({
        ...key,
        evaluatorVersion: evaluator?.version ?? null,
        sinceMs: nowMs - REJUDGE_AGREEMENT_DAYS * DAY_MS,
      }),
      this.deps.plan.findStrongerModels(monitor),
    ]);
    return {
      isOn,
      model: model ?? null,
      resultsPerDay: REJUDGE_RESULTS_PER_DAY,
      costPerDayUsd: model ? await this.costFor({ monitor, model, by, nowMs }) : null,
      lastDay: last?.day ?? null,
      stoppedBy: last?.note ?? null,
      ...agreement,
    };
  }

  /** Null for a member who may not see costs, and where the price is not known. */
  private async costFor({
    monitor,
    model,
    by,
    nowMs,
  }: {
    monitor: MonitorWithEvaluator;
    model: string;
    by: By;
    nowMs: number;
  }): Promise<number | null> {
    const { canSeeCosts } = await this.deps.traces.resolveViewerProtections({
      projectId: monitor.projectId,
      userId: by.id,
    });
    if (canSeeCosts !== true) return null;
    return (await this.deps.plan.costPerDayUsd({ monitor, model, nowMs })) || null;
  }

  private async monitorOf({ projectId, monitorId }: EvaluationReviewsInput) {
    if (!(await this.deps.editorFlag.isOnStrictly(projectId))) {
      throw new OnlineEvaluationsEditorNotEnabledError();
    }
    return this.deps.monitors.getById({ projectId, id: monitorId });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
