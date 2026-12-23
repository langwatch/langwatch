import { isDeepStrictEqual } from "node:util";

import { resolveEvaluatorEffectiveSettings } from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  MonitorParametersUnusedError,
  monitorSettingsSchema,
  type MonitorPatchInput,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

type MonitorParametersOptions = Readonly<{
  evaluators: Pick<EvaluatorApi, "getById" | "findById">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
}>;

const logger = createLogger("langwatch:monitor:parameters");

/** Whether a monitor's `parameters` are what its evaluator actually runs with. */
export class MonitorParametersService {
  static create(options: MonitorParametersOptions): MonitorParametersService {
    return new MonitorParametersService(options);
  }

  private constructor(private readonly options: MonitorParametersOptions) {}

  /**
   * Checks a patch against the evaluator the monitor runs with afterwards: the
   * one it moves to, else its own when the patch names parameters. A move
   * re-checks the stored parameters too.
   */
  async assertPatchWillRun(input: {
    existing: MonitorWithEvaluator;
    changes: MonitorPatchInput["changes"];
  }): Promise<void> {
    const { existing, changes } = input;
    // Clearing the evaluator is refused by the update itself, ahead of any parameters.
    if (changes.evaluatorId === null) return;
    const scope = { projectId: existing.projectId };
    let evaluator: Evaluator | undefined;

    if (changes.evaluatorId) {
      evaluator = await this.options.evaluators.getById({ ...scope, id: changes.evaluatorId });
    } else if (changes.parameters !== undefined && existing.evaluatorId) {
      evaluator = await this.options.evaluators.findById({ ...scope, id: existing.evaluatorId });
    }
    if (!evaluator) return;

    const stored = monitorSettingsSchema.safeParse(existing.parameters);
    await this.assertWillRun({
      evaluator,
      parameters: changes.parameters ?? (stored.success ? stored.data : undefined),
    });
  }

  /**
   * Refuses `parameters` the run would never read: the runner hands the judge
   * the evaluator's own settings whenever it has some, so parameters that
   * disagree with them would read back as the configuration while never running.
   */
  async assertWillRun(input: {
    evaluator: Pick<Evaluator, "id" | "type" | "config">;
    parameters: Record<string, unknown> | undefined;
  }): Promise<void> {
    const { evaluator, parameters } = input;
    if (!parameters || Object.keys(parameters).length === 0) return;

    const { config } = evaluator;
    const { settings, source } = resolveEvaluatorEffectiveSettings({
      config:
        config !== null && typeof config === "object" && !Array.isArray(config) ? config : null,
      parameters,
      evaluatorRecordType: evaluator.type,
      recoveryDisabled: await this.readRecoveryDisabled(),
    });
    if (source === "monitor-parameters" || isDeepStrictEqual(settings, parameters)) return;

    throw new MonitorParametersUnusedError(evaluator.id);
  }

  /** The operator's rollback switch; unreadable leaves recovery active, as the runner does. */
  async readRecoveryDisabled(): Promise<boolean> {
    try {
      return await this.options.featureFlags.isEnabled("ops_evaluator_settings_recovery_disabled", {
        kind: "system",
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Settings-recovery rollback flag could not be read, leaving recovery active",
      );

      return false;
    }
  }
}
