import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
  type EvaluationMonitorSummary,
  type EvaluationSlugLookup,
} from "@langwatch/evaluation-contract";
import { readVerdictEngine, type EvaluatorVerdictReading } from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";

import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";

type Deps = {
  monitors: Pick<MonitorApi, "findBySlug">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The monitor an evaluate call names by slug, read from its owner, as an online run reads it. */
export class EvaluationMonitorLookupService {
  private constructor(private readonly deps: Deps) {}

  static create(deps: Deps): EvaluationMonitorLookupService {
    return new EvaluationMonitorLookupService(deps);
  }

  async findMonitorBySlug(input: EvaluationSlugLookup): Promise<EvaluationMonitorSummary | null> {
    const [monitor] = await this.deps.monitors.findBySlug({
      projectId: input.projectId,
      slug: input.slug,
    });
    if (!monitor) return null;
    const verdict: EvaluatorVerdictReading = monitor.evaluator
      ? readVerdictEngine(monitor.evaluator)
      : { kind: "no_failing_answers" };

    return {
      id: monitor.id,
      name: monitor.name,
      ...(await this.asResolved(monitor)),
      enabled: monitor.enabled,
      level: monitor.level,
      evaluatorId: monitor.evaluator?.id ?? null,
      evaluatorVersion: monitor.evaluator?.version ?? null,
      verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
    };
  }

  /** A monitor with an evaluator runs its resolved version's engine and settings, as runs do. */
  private async asResolved(
    monitor: MonitorWithEvaluator,
  ): Promise<{ checkType: string; parameters: unknown }> {
    const config = monitor.evaluator?.config;
    if (!monitor.evaluator || !isRecord(config)) {
      return { checkType: monitor.checkType, parameters: monitor.parameters };
    }
    const { settings } = resolveEvaluatorEffectiveSettings({
      config,
      parameters: isRecord(monitor.parameters) ? monitor.parameters : null,
      evaluatorRecordType: monitor.evaluator.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    return {
      checkType: resolveEvaluatorEngine({
        config,
        checkType: monitor.checkType,
        evaluator: monitor.evaluator,
      }),
      parameters: settings ?? monitor.parameters,
    };
  }
}
