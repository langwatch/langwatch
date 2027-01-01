import {
  decisionAsksOf,
  evaluatorPaidSettingsOf,
  paidSettingsChangeWords,
  type AssignEvaluatorLabelInput,
  type Evaluator,
  type EvaluatorScope,
  type EvaluatorSpendingPreview,
  type EvaluatorUpdateInput,
  type RestoreEvaluatorVersionInput,
} from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorRunningEvaluator } from "@langwatch/monitor-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";
import type { EvaluatorService } from "./evaluator.service.ts";

type EvaluatorSpendingServiceOptions = Readonly<{
  evaluators: Pick<EvaluatorService, "getById">;
  versions: Pick<EvaluatorVersionService, "resolve" | "atLabelOrLatest" | "summaries">;
  engines: Pick<EvaluatorEngineService, "forSave">;
  monitors: Pick<MonitorApi, "findRunningByEvaluator">;
  workflows: Pick<WorkflowApi, "findWorkflowFlags">;
}>;

/** An evaluator as a save would leave it, whose settings are read as sent. */
type ComparedEvaluator = Omit<Evaluator, "config"> & Readonly<{ config: unknown }>;

/**
 * What the online evaluations that are on would run once an evaluator changes, read before it
 * does: another model, more text or one more question.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */
export class EvaluatorSpendingService {
  static create(options: EvaluatorSpendingServiceOptions): EvaluatorSpendingService {
    return new EvaluatorSpendingService(options);
  }

  private constructor(private readonly options: EvaluatorSpendingServiceOptions) {}

  /**
   * A save becomes the newest version, which runs wherever no label points at another.
   * @throws ValidationError as the save does, for answers or questions the judge cannot take.
   */
  async previewUpdate({
    id,
    projectId,
    data,
    failOn,
    decisionAsks,
  }: EvaluatorUpdateInput): Promise<EvaluatorSpendingPreview> {
    const evaluator = await this.options.evaluators.getById({ id, projectId });
    const { type = evaluator.type, config = evaluator.config } = data;
    // Empty where the project records no engine, and then the save leaves the stored one.
    const saved = await this.options.engines.forSave({
      evaluatorId: id,
      projectId,
      type,
      config,
      stored: evaluator.engine ?? null,
      ...(failOn === undefined ? {} : { failOn }),
      ...(decisionAsks === undefined ? {} : { decisionAsks }),
    });
    return this.preview({
      before: evaluator,
      after: { ...evaluator, type, config, ...saved },
      isReached: await this.runsNewest({ id, projectId }),
    });
  }

  /**
   * The older version becomes the newest one, which runs where no label points at another.
   * @throws EvaluatorVersionNotFoundError as the restore does.
   */
  async previewRestore({
    projectId,
    evaluatorId,
    version,
  }: RestoreEvaluatorVersionInput): Promise<EvaluatorSpendingPreview> {
    const { evaluator: after } = await this.options.versions.resolve({
      projectId,
      address: evaluatorId,
      bySlug: false,
      version,
    });
    const before = await this.options.evaluators.getById({ id: evaluatorId, projectId });
    return this.preview({
      before,
      after: { ...after, name: before.name },
      isReached: await this.runsNewest({ id: evaluatorId, projectId }),
    });
  }

  /** @throws EvaluatorVersionNotFoundError as assigning the label does. */
  async previewLabel({
    projectId,
    evaluatorId,
    label,
    version,
  }: AssignEvaluatorLabelInput): Promise<EvaluatorSpendingPreview> {
    const { evaluator: after } = await this.options.versions.resolve({
      projectId,
      address: evaluatorId,
      bySlug: false,
      version,
    });
    const evaluator = await this.options.evaluators.getById({ id: evaluatorId, projectId });
    return this.preview({
      before: await this.options.versions.atLabelOrLatest({ evaluator, label }),
      after: { ...after, name: evaluator.name },
      isReached: ({ evaluatorLabel }) => evaluatorLabel === label,
    });
  }

  private async preview({
    before,
    after,
    isReached,
  }: {
    before: ComparedEvaluator;
    after: ComparedEvaluator;
    isReached: (monitor: MonitorRunningEvaluator) => boolean;
  }): Promise<EvaluatorSpendingPreview> {
    const settings = { from: evaluatorPaidSettingsOf(before), to: evaluatorPaidSettingsOf(after) };
    const added = addedAsksOf({ before, after });
    const { name, type, config, engine, workflowId, workflowVersionId = null } = after;
    const isAnotherWorkflowVersion =
      type === "workflow" &&
      (workflowId !== before.workflowId ||
        workflowVersionId !== (before.workflowVersionId ?? null));
    const runsOn = {
      type,
      config,
      engine,
      workflowId,
      workflowVersionId: workflowVersionId ?? (await this.publishedVersionOf(after)),
    };
    const preview = { name, settings, added, isAnotherWorkflowVersion, runsOn };
    const costsMore =
      paidSettingsChangeWords(settings).length > 0 ||
      added.questions.length > 0 ||
      added.reason ||
      isAnotherWorkflowVersion;
    if (!costsMore) return { ...preview, running: [] };

    const running = await this.options.monitors.findRunningByEvaluator({
      projectId: after.projectId,
      evaluatorId: after.id,
    });
    return {
      ...preview,
      running: running.filter(isReached).map(({ id, name: called }) => ({ id, name: called })),
    };
  }

  /** The version a workflow evaluator that follows its workflow runs now; null for any other. */
  private async publishedVersionOf({
    projectId,
    workflowId,
  }: Pick<Evaluator, "projectId" | "workflowId">): Promise<string | null> {
    if (!workflowId) return null;
    const flags = await this.options.workflows.findWorkflowFlags({ workflowId, projectId });
    return flags?.publishedId ?? null;
  }

  /** A label that points at no version runs the newest one, as no label does. */
  private async runsNewest({
    id,
    projectId,
  }: EvaluatorScope): Promise<(monitor: MonitorRunningEvaluator) => boolean> {
    const summaries = await this.options.versions.summaries({ projectId, ids: [id] });
    const pointed = new Set(summaries.get(id)?.labels.map(({ label }) => label));
    return ({ evaluatorLabel }) => evaluatorLabel === null || !pointed.has(evaluatorLabel);
  }
}

/** The questions only the change asks, by id, and whether it is the first to ask for a reason. */
function addedAsksOf({
  before,
  after,
}: {
  before: ComparedEvaluator;
  after: ComparedEvaluator;
}): EvaluatorSpendingPreview["added"] {
  const { questions: saved = [], reasons: savedReasons } = decisionAsksOf(before.engine);
  const { questions = [], reasons } = decisionAsksOf(after.engine);
  const known = new Set(saved.map(({ id }) => id));
  return {
    questions: questions.flatMap(({ id }) => (known.has(id) ? [] : [id])),
    reason: !!reasons && !savedReasons,
  };
}
