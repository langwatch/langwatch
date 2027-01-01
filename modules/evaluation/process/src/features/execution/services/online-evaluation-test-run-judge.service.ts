import {
  isLlmJudgeEvaluator,
  isRetiredEvaluatorType,
  ragasJudgesOf,
} from "@langwatch/evaluator-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { ConfiguredJudge } from "../../../services/evaluation-configured-judge.service.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";
import type { EvaluationRetiredEvaluatorService } from "./evaluation-retired-evaluator.service.ts";
import type { OnlineEvaluationTestJudge } from "./online-evaluation-test-subject.service.ts";

/** The feature whose model an LLM judge saved without one runs on. */
const DEFAULT_JUDGE_FEATURE_KEY = "evaluator.create_default";

/** The judge of a test with what it leaves to the project filled in, as the run will find it. */
export type OnlineEvaluationTestRunJudge = OnlineEvaluationTestJudge &
  Readonly<{
    /** The judges that answer in place of a retired evaluator or a RAGAS check; else none. */
    standIns: readonly ConfiguredJudge[];
  }>;

export type OnlineEvaluationTestRunJudgeDeps = Readonly<{
  projectModels: Pick<EvaluationModelCascadeService, "findModelToCall">;
  retiredJudges: Pick<EvaluationRetiredEvaluatorService, "judgesOf">;
  workflows: Pick<WorkflowApi, "findWorkflowFlags">;
}>;

/**
 * Reads what a judge will really run on: the project's default model, the judge a retired
 * evaluator became and the published workflow version. Its price and the yes are read from it.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
export class OnlineEvaluationTestRunJudgeService {
  static create(deps: OnlineEvaluationTestRunJudgeDeps): OnlineEvaluationTestRunJudgeService {
    return new OnlineEvaluationTestRunJudgeService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationTestRunJudgeDeps) {}

  async asItRuns({
    projectId,
    judge,
  }: {
    projectId: string;
    judge: OnlineEvaluationTestJudge;
  }): Promise<OnlineEvaluationTestRunJudge> {
    const named = await this.onItsModel({ projectId, judge });
    return {
      ...named,
      workflowVersionId: await this.workflowVersionOf({ projectId, judge }),
      standIns: await this.standInsOf({ projectId, judge }),
    };
  }

  /** An LLM judge saved without a model, on the project's default; any other as it is. */
  private async onItsModel<Judge extends ConfiguredJudge>({
    projectId,
    judge,
  }: {
    projectId: string;
    judge: Judge;
  }): Promise<Judge> {
    const { resolved, engine, settings } = judge;
    const isLlmJudge = isLlmJudgeEvaluator(resolved.evaluatorType) && engine?.kind !== "decision";
    if (!isLlmJudge || settings?.model) return judge;
    const featureKey = DEFAULT_JUDGE_FEATURE_KEY;
    const model = await this.deps.projectModels.findModelToCall({ projectId, featureKey });
    return model === null ? judge : { ...judge, settings: { ...settings, model } };
  }

  private async standInsOf({
    projectId,
    judge: { resolved, settings },
  }: {
    projectId: string;
    judge: ConfiguredJudge;
  }): Promise<ConfiguredJudge[]> {
    const { evaluatorType, evaluatorVersion } = resolved;
    const hasStandIn =
      isRetiredEvaluatorType(evaluatorType) ||
      ragasJudgesOf({ evaluatorType, settings }).length > 0;
    if (!hasStandIn) return [];
    const asked = await this.deps.retiredJudges.judgesOf({ projectId, evaluatorType, settings });
    return Promise.all(
      asked.map(({ evaluatorType: runsAs, engine, settings: runsOn }) =>
        this.onItsModel({
          projectId,
          judge: {
            resolved: { evaluatorType: runsAs, evaluatorVersion, engine },
            engine,
            settings: runsOn,
          },
        }),
      ),
    );
  }

  /** The version the evaluator stays on, else the one its workflow has published now. */
  private async workflowVersionOf({
    projectId,
    judge: { workflowId, workflowVersionId, resolved },
  }: {
    projectId: string;
    judge: OnlineEvaluationTestJudge;
  }): Promise<string | null> {
    if (workflowVersionId !== null) return workflowVersionId;
    const [kind, named] = resolved.evaluatorType.split("/");
    const id = workflowId ?? (kind === "custom" ? named : undefined);
    if (!id) return null;
    const flags = await this.deps.workflows.findWorkflowFlags({ workflowId: id, projectId });
    return flags?.publishedId ?? null;
  }
}
