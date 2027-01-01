import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
  type EvaluationGuardrailsLookup,
  type EvaluationMonitorSummary,
  type EvaluationSlugLookup,
} from "@langwatch/evaluation-contract";
import {
  PII_DETECTION_EVALUATOR,
  readVerdictEngine,
  type EvaluatorVerdictReading,
} from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import { piiDateFieldsOf } from "../../../rules/pii-evaluation-on-model.rules.ts";
import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";

const logger = createLogger("langwatch:evaluation:monitor-lookup");

type Deps = {
  monitors: Pick<MonitorApi, "findBySlug" | "findGuardrailsByEvaluator" | "getForReaders">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** By the evaluator version the monitor runs, which its stored check type may lag behind. */
function runsPii({ checkType, evaluator }: MonitorWithEvaluator): boolean {
  const type = resolveEvaluatorEngine({
    config: evaluator?.config,
    checkType,
    evaluator: evaluator ?? null,
  });
  return type === PII_DETECTION_EVALUATOR;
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
      ...(runsPii(monitor) ? piiDateFieldsOf(monitor) : {}),
      evaluatorVersion: monitor.evaluator?.version ?? null,
      verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
    };
  }

  /**
   * What a test of a saved evaluation's PII detection is dated by, as its online runs are: one
   * moved to a newer evaluator stays older. Empty where its evaluator dates it, or a read fails.
   */
  async findPiiDateOf({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<Readonly<{ piiDatedAt?: number }>> {
    try {
      const monitor = await this.deps.monitors.getForReaders({ id: monitorId, projectId });
      return monitor.ranPiiBeforePrice ? { piiDatedAt: 0 } : {};
    } catch (error) {
      logger.warn({ projectId, monitorId, error }, "could not date the PII detection under test");
      return {};
    }
  }

  /** PII only: it is paid, so a member may switch it off, and off it must let text through. */
  async isPiiGuardrailSwitchedOff(input: EvaluationGuardrailsLookup): Promise<boolean> {
    const guardrails = await this.deps.monitors.findGuardrailsByEvaluator(input);
    if (guardrails.length === 0) return false;
    return guardrails.every((guardrail) => !guardrail.enabled && runsPii(guardrail));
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
