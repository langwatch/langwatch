import { PiiModelPlanRequiredError, type DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  Monitor,
  MonitorCreateInput,
  MonitorExperimentUpsertInput,
  MonitorToggleInput,
  MonitorUpdateInput,
} from "@langwatch/monitor-contract";
import { nowInstant } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import {
  runsPiiDetection,
  savesPiiDetectionNext,
  type PiiSwitch,
} from "../rules/monitor-pii.rules.ts";

type Deps = Readonly<{
  repository: Pick<MonitorRepository, "findById" | "findByExperiment">;
  evaluators: Pick<EvaluatorApi, "getById" | "atLabelOrLatest">;
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
}>;

type Judged = Pick<Monitor, "checkType" | "evaluatorLabel"> & {
  evaluator?: Evaluator | null | undefined;
};

type PriceAnswer = Pick<MonitorToggleInput, "confirmsPiiPrice">;

/** The yes to the price a write carries, as it is stored. */
function confirmedOf({ confirmsPiiPrice }: PriceAnswer): PiiSwitch {
  return confirmsPiiPrice ? { piiPriceConfirmedAt: nowInstant() } : {};
}

/**
 * PII detection is paid, so a write that switches it on needs the paid plan or the licence, and
 * records when it did. A yes to the price is kept, and never asked for here.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
export class MonitorPiiSwitchService {
  static create(deps: Deps): MonitorPiiSwitchService {
    return new MonitorPiiSwitchService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  async onCreate(input: MonitorCreateInput & Pick<Judged, "evaluator">): Promise<PiiSwitch> {
    if (input.enabled === false || !(await this.runsPii(input))) return {};
    return this.switchOn(input);
  }

  async onToggle(input: MonitorToggleInput): Promise<PiiSwitch> {
    if (!input.enabled) return {};
    const monitor = await this.deps.repository.findById(input);
    return monitor && (await this.runsPii(monitor)) ? this.switchOn(input) : {};
  }

  /** A save of PII detection that is on switches nothing on, unless it carries a yes. */
  async onUpdate(input: MonitorUpdateInput & { keepsCheckType?: true }): Promise<PiiSwitch> {
    const { projectId, evaluatorId } = input;
    if (input.enabled === false) return {};
    const existing = await this.deps.repository.findById(input);
    if (!existing || !(input.enabled ?? existing.enabled)) return {};
    if (existing.enabled && (await this.runsPii(existing))) {
      return input.confirmsPiiPrice ? this.switchOn(input) : {};
    }
    if (savesPiiDetectionNext({ input, existing })) return this.switchOn(input);
    const evaluator = evaluatorId
      ? await this.deps.evaluators.getById({ id: evaluatorId, projectId })
      : existing.evaluator;
    const checkType = input.keepsCheckType ? existing.checkType : input.checkType;
    const evaluatorLabel =
      input.evaluatorLabel === undefined ? existing.evaluatorLabel : input.evaluatorLabel;
    const isPii = await this.runsPii({ checkType, evaluator, evaluatorLabel });
    return isPii ? this.switchOn(input) : {};
  }

  async onPublish(input: MonitorExperimentUpsertInput): Promise<PiiSwitch> {
    if (!input.enabled || !runsPiiDetection(input)) return {};
    const [existing] = await this.deps.repository.findByExperiment(input);
    if (existing?.enabled && runsPiiDetection(existing)) return {};
    return this.switchOn(input);
  }

  /** By the version its label points at; without a label the evaluator is its latest version. */
  private async runsPii({ checkType, evaluator, evaluatorLabel: label }: Judged): Promise<boolean> {
    const version =
      evaluator && label
        ? await this.deps.evaluators.atLabelOrLatest({ evaluator, label })
        : evaluator;
    return runsPiiDetection({ checkType, evaluator: version });
  }

  /**
   * Access that cannot be read, a server with no PII model, or a price still to accept in Data
   * privacy lets the switch through: the run asks again, and bills nothing without them.
   */
  private async switchOn(input: PriceAnswer & { projectId: string }): Promise<PiiSwitch> {
    const { projectId } = input;
    const access = await this.deps.privacy.getPiiEvaluationAccess({ projectId });
    if (access.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: access.selfHosted });
    }
    if (access.kind === "not_paid" && access.reason === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: false });
    }
    return { piiEnabledAt: nowInstant(), ...confirmedOf(input) };
  }
}
