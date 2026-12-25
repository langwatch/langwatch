import { PiiModelPlanRequiredError, type DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  MonitorCreateInput,
  MonitorExperimentUpsertInput,
  MonitorToggleInput,
  MonitorUpdateInput,
} from "@langwatch/monitor-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { runsPiiDetection } from "../rules/monitor-pii.rules.ts";

type Deps = Readonly<{
  repository: Pick<MonitorRepository, "findById" | "findByExperiment">;
  evaluators: Pick<EvaluatorApi, "getById">;
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
}>;

/** What a write that switches PII detection on stores; empty for every other write. */
type SwitchedOn = { piiEnabledAt?: Instant };

/**
 * PII detection is paid, so a write that switches it on needs the paid plan or the licence, and
 * records when it did. @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
export class MonitorPiiSwitchService {
  static create(deps: Deps): MonitorPiiSwitchService {
    return new MonitorPiiSwitchService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  async onCreate(
    input: MonitorCreateInput & Pick<Parameters<typeof runsPiiDetection>[0], "evaluator">,
  ): Promise<SwitchedOn> {
    if (input.enabled === false || !runsPiiDetection(input)) return {};
    return this.switchOn(input);
  }

  async onToggle(input: MonitorToggleInput): Promise<SwitchedOn> {
    if (!input.enabled) return {};
    const monitor = await this.deps.repository.findById(input);
    return monitor && runsPiiDetection(monitor) ? this.switchOn(input) : {};
  }

  /** A save of PII detection that is already on switches nothing on. */
  async onUpdate(input: MonitorUpdateInput & { keepsCheckType?: true }): Promise<SwitchedOn> {
    const { projectId, evaluatorId } = input;
    if (input.enabled === false) return {};
    const existing = await this.deps.repository.findById(input);
    if (!existing || !(input.enabled ?? existing.enabled)) return {};
    if (existing.enabled && runsPiiDetection(existing)) return {};
    const evaluator = evaluatorId
      ? await this.deps.evaluators.getById({ id: evaluatorId, projectId })
      : existing.evaluator;
    const checkType = input.keepsCheckType ? existing.checkType : input.checkType;
    return runsPiiDetection({ checkType, evaluator }) ? this.switchOn(input) : {};
  }

  async onPublish(input: MonitorExperimentUpsertInput): Promise<SwitchedOn> {
    if (!input.enabled || !runsPiiDetection(input)) return {};
    const [existing] = await this.deps.repository.findByExperiment(input);
    if (existing?.enabled && runsPiiDetection(existing)) return {};
    return this.switchOn(input);
  }

  /** Access that cannot be read lets the switch through: the run asks again and never bills. */
  private async switchOn({ projectId }: { projectId: string }): Promise<SwitchedOn> {
    const access = await this.deps.privacy.getPiiEvaluationAccess({ projectId });
    if (access.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: access.selfHosted });
    }
    return { piiEnabledAt: nowInstant() };
  }
}
