import { isDeepStrictEqual } from "node:util";

import { resolveEvaluatorEffectiveSettings } from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  MonitorParametersUnusedError,
  monitorSettingsSchema,
  type MonitorModelRun,
  type MonitorPromptConditions,
  type MonitorPatchInput,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import { type MonitorModelRunRow, monitorModelRunOf } from "../rules/monitor-model-count.rules.ts";
import {
  findMonitorPromptConditions,
  type MonitorPromptRow,
} from "../rules/monitor-prompt-conditions.rules.ts";

type MonitorParametersOptions = Readonly<{
  evaluators: Pick<EvaluatorApi, "getById" | "findById" | "atLabelOrLatest">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
}>;

/** Labelled evaluators one staff read looks up at once. */
const LABEL_READS_IN_FLIGHT = 8;

type LabelledRow = Pick<MonitorModelRunRow, "evaluatorId" | "evaluatorLabel" | "projectId">;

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

  /** Which models each monitor runs. A pinned label's version says whose settings apply. */
  async modelRunsOf(input: {
    rows: readonly MonitorModelRunRow[];
    models: readonly string[];
  }): Promise<MonitorModelRun[]> {
    const { rows, models } = input;
    if (rows.length === 0) return [];
    const recoveryDisabled = await this.readRecoveryDisabled();
    const labelled = await this.atTheirLabels(rows);
    return labelled.map((row) => monitorModelRunOf({ row, models, recoveryDisabled }));
  }

  /** The tags in the judge prompts monitors run from their own settings. */
  async promptConditionsOf(rows: readonly MonitorPromptRow[]): Promise<MonitorPromptConditions[]> {
    if (rows.length === 0) return [];
    const recoveryDisabled = await this.readRecoveryDisabled();
    const labelled = await this.atTheirLabels(rows);
    return labelled.flatMap((row) => findMonitorPromptConditions({ row, recoveryDisabled }));
  }

  /** Each row with its evaluator at the pinned label, read once per evaluator and label. */
  private async atTheirLabels<Row extends LabelledRow>(rows: readonly Row[]): Promise<Row[]> {
    const pinned = new Map(rows.map((row) => [pinKeyOf(row), row]));
    const evaluators = new Map<string, Evaluator>();
    await pMapLimited({
      items: [...pinned],
      concurrency: LABEL_READS_IN_FLIGHT,
      fn: async ([key, { evaluatorId, evaluatorLabel: label, projectId }]) => {
        if (evaluatorId === null || label === null) return;
        const evaluator = await this.options.evaluators.findById({ id: evaluatorId, projectId });
        if (!evaluator) return;
        const atLabel = await this.options.evaluators.atLabelOrLatest({ evaluator, label });
        evaluators.set(key, atLabel);
      },
    });
    return rows.map((row) => {
      const evaluator = evaluators.get(pinKeyOf(row));
      return evaluator ? { ...row, evaluator } : row;
    });
  }

  /** The operator's rollback switch; unreadable leaves recovery active, as the runner does. */
  async readRecoveryDisabled(): Promise<boolean> {
    try {
      return await this.options.featureFlags.isEnabled("ops_evaluator_settings_recovery_disabled", {
        kind: "system",
      });
    } catch (error) {
      logger.warn(
        { error },
        "Settings-recovery rollback flag could not be read, leaving recovery active",
      );

      return false;
    }
  }
}

function pinKeyOf({ projectId, evaluatorId, evaluatorLabel }: LabelledRow): string {
  return JSON.stringify([projectId, evaluatorId, evaluatorLabel]);
}
