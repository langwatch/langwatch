import type { OnlineEvaluationTestInput } from "@langwatch/evaluation-contract";
import {
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorEngine,
  isJudgeEngine,
} from "@langwatch/evaluator-contract";

import { engineTaughtBy } from "../../../rules/evaluation-judge-examples.rules.ts";

type Draft = Pick<OnlineEvaluationTestInput["draft"], "examplesOf" | "settings"> & {
  engine: EvaluatorEngine | null;
};

type EvaluationDraftExamplesDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "getById" | "atLabelOrLatest">;
}>;

/**
 * The corrected examples a draft's judge reads: those of the saved evaluator it edits or picked,
 * at the version its online runs read, so Test it judges as they do (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
export class EvaluationDraftExamplesService {
  static create(deps: EvaluationDraftExamplesDeps): EvaluationDraftExamplesService {
    return new EvaluationDraftExamplesService(deps);
  }

  private constructor(private readonly deps: EvaluationDraftExamplesDeps) {}

  /** The draft with the saved evaluator's examples its judge can still answer. */
  async taught<Given extends Draft>({
    projectId,
    draft,
  }: {
    projectId: string;
    draft: Given;
  }): Promise<Given> {
    const { engine, examplesOf, settings } = draft;
    if (!engine || !isJudgeEngine(engine) || !examplesOf) return draft;
    const evaluator = await this.evaluatorOf({ projectId, examplesOf });
    return { ...draft, engine: engineTaughtBy({ engine, settings, evaluator }) };
  }

  private async evaluatorOf({
    projectId,
    examplesOf: { evaluatorId: id, label },
  }: {
    projectId: string;
    examplesOf: NonNullable<Draft["examplesOf"]>;
  }): Promise<Evaluator> {
    const evaluator = await this.deps.evaluators.getById({ id, projectId });
    return this.deps.evaluators.atLabelOrLatest({ evaluator, label: label ?? null });
  }
}
