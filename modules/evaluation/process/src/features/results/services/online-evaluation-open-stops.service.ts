/**
 * Where stopped evaluations stand now: a raised budget, or a check no limit stops, ends a stop
 * still marked. A failed or slow read, or a judge of an unknown model, leaves the mark as it is.
 * Spec: modules/evaluation/specs/online-evaluation-results.feature
 */
import { resolveEvaluatorEffectiveSettings } from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { z } from "zod";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import {
  batchCallsAModel,
  batchRunsTopicClustering,
} from "../../../rules/evaluation-batch.rules.ts";
import { resolvedVersionOf } from "../../../rules/evaluation-resolved-version.rules.ts";
import { stopEndOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { EvaluationRetiredEvaluatorService } from "../../execution/services/evaluation-retired-evaluator.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";

/** A results page waits this long for the budgets, then leaves the marks as they are. */
const STOPS_TIMEOUT_MS = 1_500;

type OnlineEvaluationOpenStopsDeps = Readonly<{
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
  /** The model a live run asks the budgets for, a retired or moved check's included. */
  retiredJudges: Pick<EvaluationRetiredEvaluatorService, "askedModelOf" | "judgesOf">;
  timeoutMs?: number | undefined;
}>;

/** A stop as the budgets read now; `waits_for_raise` is one that no reset ends. */
export type OpenStop =
  | Readonly<{ kind: "ended" }>
  | Readonly<{ kind: "waits_for_raise" }>
  | Readonly<{ kind: "waits_for_reset"; resumesAt: number }>;

const recordSchema = z.record(z.string(), z.unknown());

export class OnlineEvaluationOpenStopsService {
  static create(deps: OnlineEvaluationOpenStopsDeps): OnlineEvaluationOpenStopsService {
    return new OnlineEvaluationOpenStopsService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationOpenStopsDeps) {}

  /** Each marked monitor's stop, for those whose budgets answered in time. */
  async findByMonitor({
    projectId,
    monitors,
    nowMs,
  }: {
    projectId: string;
    monitors: readonly MonitorWithEvaluator[];
    nowMs: number;
  }): Promise<Map<string, OpenStop>> {
    const marked = monitors.filter(({ cappedUntil }) => (cappedUntil?.getTime() ?? 0) > nowMs);
    const stops = new Map<string, OpenStop>();
    if (marked.length === 0) return stops;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.deps.timeoutMs ?? STOPS_TIMEOUT_MS);
    });
    const isRecoveryOff = this.deps.settingsRecovery.isDisabled();
    const checks = marked.map(async (monitor) => {
      const stop = await this.findStop({ projectId, monitor, isRecoveryOff });
      if (stop) stops.set(monitor.id, stop);
    });
    await Promise.race([Promise.all(checks), deadline]);
    clearTimeout(timer);
    // A copy, so a check that answers past the deadline changes nothing the page already read.
    return new Map(stops);
  }

  private async findStop({
    projectId,
    monitor,
    isRecoveryOff,
  }: {
    projectId: string;
    monitor: MonitorWithEvaluator;
    isRecoveryOff: Promise<boolean>;
  }): Promise<OpenStop | undefined> {
    if (monitor.executionMode === "AS_GUARDRAIL" || !batchCallsAModel(monitor)) {
      return { kind: "ended" };
    }
    // Its two models are the project's, which only its own run reads.
    if (batchRunsTopicClustering(monitor)) return undefined;
    try {
      const { settings } = resolveEvaluatorEffectiveSettings({
        config: recordSchema.safeParse(monitor.evaluator?.config).data,
        parameters: recordSchema.safeParse(monitor.parameters).data,
        evaluatorRecordType: monitor.evaluator?.type,
        recoveryDisabled: await isRecoveryOff,
      });
      const { evaluatorType, evaluatorVersion } = resolvedVersionOf(monitor);
      const { retiredJudges } = this.deps;
      const [retired] = await retiredJudges.judgesOf({ projectId, evaluatorType, settings });
      const { model } = await retiredJudges.askedModelOf({
        projectId,
        evaluatorType,
        evaluatorId: monitor.evaluatorId,
        evaluatorVersion,
        settings: retired ? { ...settings, ...retired.settings } : settings,
      });
      if (retired && model === undefined) return undefined;
      const check = await this.deps.budgets.checkOnlineEvaluationBudget({
        projectId,
        onlineEvaluationId: monitor.id,
        dailyCapUsd: monitor.dailyCapUsd ?? null,
        model,
        isFresh: true,
      });
      // Without the judge's model, a budget limited to its provider was not asked.
      if (check.decision === "allow") return model === undefined ? undefined : { kind: "ended" };
      if (check.decision !== "stop") return undefined;
      const { resumesAt } = check.stop;
      // The limit that could not be read may be the one that set the later mark.
      const isSooner = stopEndOf(check.stop) < (monitor.cappedUntil?.getTime() ?? 0);
      if (check.isPartial && isSooner) return undefined;
      return resumesAt === null
        ? { kind: "waits_for_raise" }
        : { kind: "waits_for_reset", resumesAt };
    } catch {
      return undefined;
    }
  }
}
