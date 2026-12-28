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
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationDailyCheckRepository } from "../../../repositories/evaluation-daily-check.repository.ts";
import {
  isCheckedDaily,
  REJUDGE_AGREEMENT_DAYS,
  rejudgeEligibilityOf,
} from "../../../rules/evaluation-daily-check.rules.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationRejudgePlanService } from "./evaluation-rejudge-plan.service.ts";

const logger = createLogger("langwatch:evaluation:checks");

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
    return this.checksOf({ monitor, rejudge: this.rejudgeOf({ monitor, by }) });
  }

  private async checksOf({
    monitor,
    rejudge: reading,
  }: {
    monitor: MonitorWithEvaluator;
    rejudge: Promise<EvaluationRejudge | null>;
  }): Promise<EvaluationChecks> {
    const { projectId, id: monitorId } = monitor;
    const [[thumbs], rejudge] = await Promise.all([
      this.deps.checks.findChecks({ projectId, monitorId, kind: "thumbs", limit: 1 }),
      reading,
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
      // It is off by now, so a model or a price that cannot be read is left out, not an error.
      const rejudge = this.rejudgeOf({ monitor, by }).catch((error: unknown) => {
        logger.warn({ ...key, error }, "Judging again was switched off; its details are left out");
        return null;
      });
      return this.checksOf({ monitor, rejudge });
    }
    if (rejudgeEligibilityOf(monitor).kind === "eligible") {
      const [model] = await this.deps.plan.findStrongerModels(monitor);
      const nowMs = this.now();
      if (model && (await this.costFor({ monitor, model, by, nowMs })) !== null) {
        await this.deps.checks.switchRejudgeOn({ ...key, userId: by.id, nowMs });
      }
    }
    return this.getChecks(key, by);
  }

  /** Null where the evaluation's answers cannot be judged again and it is not switched on. */
  private async rejudgeOf({
    monitor,
    by,
  }: {
    monitor: MonitorWithEvaluator;
    by: By;
  }): Promise<EvaluationRejudge | null> {
    const isOffered = rejudgeEligibilityOf(monitor).kind === "eligible";
    const { projectId, id: monitorId, evaluator, evaluatorSince } = monitor;
    const key = { projectId, monitorId };
    const isOn = await this.deps.checks.isRejudgeOn(key);
    if (!isOffered && !isOn) return null;
    const nowMs = this.now();
    const [[last], agreement, [model]] = await Promise.all([
      this.deps.checks.findChecks({ ...key, kind: "rejudge", limit: 1 }),
      this.deps.checks.countAgreement({
        ...key,
        evaluatorVersion: evaluator?.version ?? null,
        // Another evaluator may have had the same version number before this one.
        sinceMs: Math.max(nowMs - REJUDGE_AGREEMENT_DAYS * DAY_MS, evaluatorSince?.getTime() ?? 0),
      }),
      isOffered ? this.deps.plan.findStrongerModels(monitor) : [],
    ]);
    return {
      isOn,
      isOffered,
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
