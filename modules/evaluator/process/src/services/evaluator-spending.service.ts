import {
  evaluatorModelsOf,
  type AssignEvaluatorLabelInput,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorScope,
  type EvaluatorSpendingPreview,
} from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorRunningEvaluator } from "@langwatch/monitor-contract";

import type { EvaluatorVersionService } from "./evaluator-version.service.ts";
import type { EvaluatorService } from "./evaluator.service.ts";

type EvaluatorSpendingServiceOptions = Readonly<{
  evaluators: Pick<EvaluatorService, "getById">;
  versions: Pick<EvaluatorVersionService, "resolve" | "atLabelOrLatest" | "summaries">;
  monitors: Pick<MonitorApi, "findRunningByEvaluator">;
}>;

/**
 * Which model the online evaluations that are on would run once an evaluator changes, read before
 * it does. Spec: specs/langy/langy-spending-confirmation.feature
 */
export class EvaluatorSpendingService {
  static create(options: EvaluatorSpendingServiceOptions): EvaluatorSpendingService {
    return new EvaluatorSpendingService(options);
  }

  private constructor(private readonly options: EvaluatorSpendingServiceOptions) {}

  /** A new config becomes the newest version, which runs wherever no label points at another. */
  async previewUpdate({
    id,
    projectId,
    config,
  }: EvaluatorScope & { config: EvaluatorConfig }): Promise<EvaluatorSpendingPreview> {
    const evaluator = await this.options.evaluators.getById({ id, projectId });
    return this.preview({
      before: evaluator,
      after: { ...evaluator, config },
      isReached: await this.runsNewest({ id, projectId }),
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
    before: Evaluator;
    after: Evaluator;
    isReached: (monitor: MonitorRunningEvaluator) => boolean;
  }): Promise<EvaluatorSpendingPreview> {
    const model = { from: judgeModelOf(before), to: judgeModelOf(after) };
    const { name } = after;
    if (model.from === model.to) return { name, model, runningCount: 0 };

    const running = await this.options.monitors.findRunningByEvaluator({
      projectId: after.projectId,
      evaluatorId: after.id,
    });
    return { name, model, runningCount: running.filter(isReached).length };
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

/** The model the judge answers with; empty when its settings name none. */
function judgeModelOf({ type, config }: Pick<Evaluator, "type" | "config">): string {
  return evaluatorModelsOf({ type, config })[0] ?? "";
}
