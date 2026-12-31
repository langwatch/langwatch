import {
  type DataPrivacyApi,
  isBeforePiiChecksPayer,
  piiCheckDatingOf,
  PiiChecksPriceAdminOnlyError,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  Monitor,
  MonitorCreateInput,
  MonitorExperimentUpsertInput,
  MonitorToggleInput,
  MonitorUpdateInput,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import { fromDate } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { runsPiiDetection, savesPiiDetectionNext } from "../rules/monitor-pii.rules.ts";

const logger = createLogger("langwatch:monitor:pii-switch");

type Deps = Readonly<{
  repository: Pick<MonitorRepository, "findById">;
  evaluators: Pick<EvaluatorApi, "getById" | "atLabelOrLatest" | "detectedPiiBeforePayer">;
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess" | "getPiiCheckTerms">;
}>;

type Judged = Pick<Monitor, "checkType" | "evaluatorLabel"> & {
  evaluator?: Evaluator | null | undefined;
};

/** An evaluation that already ran PII detection. */
type Existing = Pick<Monitor, "createdAt" | "evaluatorSince"> & {
  evaluator?: Pick<Evaluator, "id" | "createdAt"> | null | undefined;
  /** The other evaluator the write moves it to. */
  movedTo?: string | undefined;
};

/**
 * PII detection is paid, so a write that switches it on needs the paid plan or the licence and an
 * accepted price, but for an evaluation older than the price: without a payer it runs for free.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
export class MonitorPiiSwitchService {
  static create(deps: Deps): MonitorPiiSwitchService {
    return new MonitorPiiSwitchService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  async onCreate(input: MonitorCreateInput & Pick<Judged, "evaluator">): Promise<void> {
    if (input.enabled === false || !(await this.runsPii(input))) return;
    await this.switchOn(input);
  }

  /** One that is on already switches nothing on. */
  async onToggle(input: MonitorToggleInput): Promise<void> {
    if (!input.enabled) return;
    const monitor = await this.deps.repository.findById(input);
    if (!monitor || monitor.enabled || !(await this.runsPii(monitor))) return;
    await this.switchOn({ projectId: input.projectId, existing: monitor });
  }

  /** A save of PII detection that is on already switches nothing on. */
  async onUpdate(
    input: MonitorUpdateInput &
      Pick<Parameters<MonitorRepository["update"]>[0], "keepsCheckType" | "read">,
  ): Promise<void> {
    const { projectId, evaluatorId } = input;
    if (input.enabled === false) return;
    const existing = await this.deps.repository.findById(input);
    if (!existing || !(input.enabled ?? existing.enabled)) return;
    // A row that changed since it was read refuses this write, so it switches nothing on.
    if (input.read && !input.read.revision.equals(fromDate(existing.updatedAt))) return;
    if (existing.enabled && (await this.runsPii(existing))) return;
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
    if (!isPii) return;
    const ranPii = await this.runsPii(existing);
    const isMoved = existing.evaluator && evaluatorId && evaluatorId !== existing.evaluator.id;
    const movedTo = isMoved ? evaluatorId : undefined;
    await this.switchOn({ projectId, ...(ranPii && { existing: { ...existing, movedTo } }) });
  }

  /** Decided on the row the publish writes over, so its write is refused once that changed. */
  async onPublish({
    input,
    existing,
  }: {
    input: MonitorExperimentUpsertInput;
    existing: Monitor | undefined;
  }): Promise<void> {
    if (!input.enabled || !runsPiiDetection(input)) return;
    const ranPii = existing !== undefined && runsPiiDetection(existing);
    if (ranPii && existing.enabled) return;
    await this.switchOn({ projectId: input.projectId, ...(ranPii && { existing }) });
  }

  /** Whether PII detection is older than its price: on, as its runs ask; off, as its switch. */
  async withPiiAge({
    projectId,
    monitors,
  }: {
    projectId: string;
    /** Each with the evaluator version it runs. */
    monitors: readonly MonitorWithEvaluator[];
  }): Promise<MonitorWithEvaluator[]> {
    return Promise.all(
      monitors.map(async (monitor) =>
        runsPiiDetection(monitor)
          ? {
              ...monitor,
              ranPiiBeforePrice: await this.isOlderThanPrice({
                projectId,
                existing: monitor,
                asRun: monitor.enabled,
              }),
            }
          : monitor,
      ),
    );
  }

  /**
   * By its own date; an evaluator it was moved to, or had before the price, tells its own. One that
   * cannot be read counts as older, as its run keeps checking then.
   */
  private async isOlderThanPrice({
    projectId,
    existing: { evaluator, movedTo, ...own },
    asRun = false,
  }: {
    projectId: string;
    existing: Existing;
    /** A run dates a newer evaluation by its evaluator too; a switch refuses it. */
    asRun?: boolean;
  }): Promise<boolean> {
    if (!asRun && !isBeforePiiChecksPayer({ at: own.createdAt.getTime() })) return false;
    const dating = piiCheckDatingOf({
      madeAt: fromDate(own.createdAt),
      movedAt: own.evaluatorSince ? fromDate(own.evaluatorSince) : null,
      evaluatorMadeAt: evaluator ? fromDate(evaluator.createdAt) : null,
    });
    if (!movedTo && dating.kind === "own_date") {
      return isBeforePiiChecksPayer({ at: dating.at.epochMilliseconds });
    }
    const evaluatorId = movedTo ?? evaluator?.id;
    if (!evaluatorId) return false;
    return this.deps.evaluators
      .detectedPiiBeforePayer({ projectId, evaluatorId })
      .catch((error: unknown) => {
        logger.warn(
          { projectId, evaluatorId, error },
          "could not read whether PII detection is older than its price",
        );
        return true;
      });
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
   * Access that cannot be read, or a server with no PII model, lets the switch through: the run
   * asks again, and charges nothing without them.
   */
  private async switchOn({
    projectId,
    existing,
  }: {
    projectId: string;
    existing?: Existing;
  }): Promise<void> {
    const access = await this.deps.privacy.getPiiEvaluationAccess({ projectId });
    const isUnpaid =
      access.kind === "not_paid" || (access.kind === "plan_required" && !access.selfHosted);
    if (isUnpaid && existing && (await this.isOlderThanPrice({ projectId, existing }))) return;
    if (access.kind === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: access.selfHosted });
    }
    if (access.kind === "not_paid" && access.reason === "plan_required") {
      throw new PiiModelPlanRequiredError({ selfHosted: false });
    }
    if (access.kind === "available" || access.kind === "not_paid") {
      const { terms } = await this.deps.privacy.getPiiCheckTerms({ projectId });
      if (terms.kind === "not_accepted") throw new PiiChecksPriceAdminOnlyError();
    }
  }
}
