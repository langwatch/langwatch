import { PiiModelPlanRequiredError, type DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  Monitor,
  MonitorCreateInput,
  MonitorExperimentUpsertInput,
  MonitorToggleInput,
  MonitorUpdateInput,
} from "@langwatch/monitor-contract";
import { fromDate, nowInstant } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import {
  runsPiiDetection,
  savesPiiDetectionNext,
  type PiiSwitch,
} from "../rules/monitor-pii.rules.ts";

type Deps = Readonly<{
  repository: Pick<MonitorRepository, "findById">;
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
    if (input.enabled === false) return {};
    const monitor = await this.deps.repository.findById(input);
    if (!monitor || !(await this.runsPii(monitor))) return {};
    // A yes on its own leaves one that is paused paused, so nothing is switched on.
    const isOn = input.enabled ?? monitor.enabled;
    return isOn ? this.switchOn(input) : confirmedOf(input);
  }

  /** A save of PII detection that is on switches nothing on, unless it carries a yes. */
  async onUpdate(
    input: MonitorUpdateInput &
      Pick<Parameters<MonitorRepository["update"]>[0], "keepsCheckType" | "read">,
  ): Promise<PiiSwitch> {
    const { projectId, evaluatorId } = input;
    if (input.enabled === false) return {};
    const existing = await this.deps.repository.findById(input);
    if (!existing || !(input.enabled ?? existing.enabled)) return {};
    // A row that changed since it was read refuses this write, so it switches nothing on.
    if (input.read && !input.read.revision.equals(fromDate(existing.updatedAt))) return {};
    const isOnAlready = existing.enabled && (await this.runsPii(existing));
    if (isOnAlready && !input.confirmsPiiPrice) return {};
    const evaluator = evaluatorId
      ? await this.deps.evaluators.getById({ id: evaluatorId, projectId })
      : existing.evaluator;
    const checkType = input.keepsCheckType ? existing.checkType : input.checkType;
    const evaluatorLabel =
      input.evaluatorLabel === undefined ? existing.evaluatorLabel : input.evaluatorLabel;
    const isLatestPii = runsPiiDetection({ checkType: existing.checkType, evaluator });
    const isPii =
      savesPiiDetectionNext({ input, existing, isLatestPii }) ||
      (await this.runsPii({ checkType, evaluator, evaluatorLabel }));
    return isPii ? this.switchOn(input) : {};
  }

  /** Decided on the row the publish writes over, so its write is refused once that changed. */
  async onPublish({
    input,
    existing,
  }: {
    input: MonitorExperimentUpsertInput;
    existing: Monitor | undefined;
  }): Promise<PiiSwitch> {
    if (!input.enabled || !runsPiiDetection(input)) return {};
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
