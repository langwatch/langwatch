import {
  resolveEvaluatorEffectiveSettings,
  type EvaluationMonitorSummary,
  type EvaluationSlugLookup,
} from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";

import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";

type Deps = {
  monitors: Pick<MonitorApi, "findBySlug">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The monitor an evaluate call names by slug, read from its owner, at its evaluator label. */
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

    return {
      id: monitor.id,
      name: monitor.name,
      ...(await this.atLabel(monitor)),
      enabled: monitor.enabled,
    };
  }

  /** A labelled monitor runs its labelled version's engine and settings; others run as stored. */
  private async atLabel(
    monitor: MonitorWithEvaluator,
  ): Promise<{ checkType: string; parameters: unknown }> {
    const config = monitor.evaluator?.config;
    if (!monitor.evaluatorLabel || !monitor.evaluator || !isRecord(config)) {
      return { checkType: monitor.checkType, parameters: monitor.parameters };
    }
    const { settings } = resolveEvaluatorEffectiveSettings({
      config,
      parameters: isRecord(monitor.parameters) ? monitor.parameters : null,
      evaluatorRecordType: monitor.evaluator.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    const engine = config.evaluatorType;
    return {
      checkType: typeof engine === "string" && engine.length > 0 ? engine : monitor.checkType,
      parameters: settings ?? monitor.parameters,
    };
  }
}
