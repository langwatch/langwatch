import { isDeepStrictEqual } from "node:util";

import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
} from "@langwatch/evaluation-contract";
import {
  readVerdictEngine,
  type Evaluator,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  enabledGuardrailMonitorSchema,
  MonitorParametersUnusedError,
  monitorSettingsSchema,
  type EnabledGuardrailMonitor,
  type MonitorPatchInput,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

type MonitorParametersOptions = Readonly<{
  evaluators: Pick<EvaluatorApi, "getById" | "findById" | "atLabelOrLatest">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
}>;

const logger = createLogger("langwatch:monitor:parameters");

/** What a monitor's evaluator actually runs with, and whether its `parameters` are that. */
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

  /** Each guardrail with the version it runs: its label's, else the latest. */
  async guardrailsAsTheyRun({
    projectId,
    monitors,
  }: {
    projectId: string;
    monitors: readonly EnabledGuardrailMonitor[];
  }): Promise<EnabledGuardrailMonitor[]> {
    const recoveryDisabled = await this.readRecoveryDisabled();
    const reads = new Map<string, Promise<Evaluator | undefined>>();
    const evaluatorOf = (id: string): Promise<Evaluator | undefined> => {
      const read = reads.get(id) ?? this.options.evaluators.findById({ id, projectId });
      reads.set(id, read);
      return read;
    };
    const versions = new Map<string, Promise<Evaluator>>();
    const versionOf = (evaluator: Evaluator, label: string | null): Promise<Evaluator> => {
      const key = JSON.stringify([evaluator.id, label]);
      const read =
        versions.get(key) ?? this.options.evaluators.atLabelOrLatest({ evaluator, label });
      versions.set(key, read);
      return read;
    };
    return Promise.all(
      monitors.map(async (monitor) => {
        const evaluator = await evaluatorOf(monitor.evaluatorId);
        if (!evaluator) return monitor;
        return this.guardrailAt({
          monitor,
          evaluator: await versionOf(evaluator, monitor.evaluatorLabel ?? null),
          recoveryDisabled,
        });
      }),
    );
  }

  /** A guardrail runs its evaluator at its label, else the latest: engine, settings and number. */
  private guardrailAt({
    monitor,
    evaluator,
    recoveryDisabled,
  }: {
    monitor: EnabledGuardrailMonitor;
    evaluator: Evaluator;
    recoveryDisabled: boolean;
  }): EnabledGuardrailMonitor {
    const { config } = evaluator;
    const record =
      config !== null && typeof config === "object" && !Array.isArray(config) ? config : null;
    const parameters =
      monitor.parameters !== null &&
      typeof monitor.parameters === "object" &&
      !Array.isArray(monitor.parameters)
        ? monitor.parameters
        : null;
    const { settings } = resolveEvaluatorEffectiveSettings({
      config: record,
      parameters,
      evaluatorRecordType: evaluator.type,
      recoveryDisabled,
    });
    const verdict = readVerdictEngine(evaluator);
    return enabledGuardrailMonitorSchema.parse({
      ...monitor,
      checkType: resolveEvaluatorEngine({
        config: record,
        checkType: monitor.checkType,
        evaluator,
      }),
      parameters: settings ?? monitor.parameters,
      workflowId: evaluator.type === "workflow" ? evaluator.workflowId : monitor.workflowId,
      evaluatorVersion: evaluator.version ?? null,
      verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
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
