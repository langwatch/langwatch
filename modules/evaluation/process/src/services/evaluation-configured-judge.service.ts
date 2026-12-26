import { type EvaluatorEngine, judgeEngineOnSettings } from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";

import { EvaluatorSettingsService } from "../features/evaluators/services/evaluator-settings.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "../features/execution/services/evaluation-settings-recovery-switch.service.ts";
import {
  type ResolvedEvaluatorVersion,
  resolvedVersionOf,
} from "../rules/evaluation-resolved-version.rules.ts";

/** How an evaluation judges: its version, engine and settings, as the judge call resolves them. */
export type ConfiguredJudge = Readonly<{
  resolved: ResolvedEvaluatorVersion;
  engine: EvaluatorEngine | null;
  settings: Record<string, unknown> | null | undefined;
}>;

type EvaluationConfiguredJudgeDeps = Readonly<{
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
}>;

/** Reads the judge an online evaluation is configured with, as its runs do, without running it. */
export class EvaluationConfiguredJudgeService {
  static create(deps: EvaluationConfiguredJudgeDeps): EvaluationConfiguredJudgeService {
    return new EvaluationConfiguredJudgeService(deps, EvaluatorSettingsService.create());
  }

  private constructor(
    private readonly deps: EvaluationConfiguredJudgeDeps,
    private readonly settings: EvaluatorSettingsService,
  ) {}

  async judgeOf(
    monitor: Pick<MonitorWithEvaluator, "evaluator" | "checkType" | "parameters">,
  ): Promise<ConfiguredJudge> {
    const resolved = resolvedVersionOf(monitor);
    const { settings } = this.settings.resolve({
      config: monitor.evaluator?.config as Record<string, unknown> | null,
      parameters: monitor.parameters as Record<string, unknown> | null,
      evaluatorRecordType: monitor.evaluator?.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    const engine = resolved.engine
      ? judgeEngineOnSettings({
          engine: resolved.engine,
          settings,
          isDecisionModel: isDecisionModelId,
        })
      : null;
    return { resolved, settings, engine };
  }
}
