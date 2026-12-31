/**
 * A check whose id means a judge: a RAGAS check asks an LLM judge on the model it names, whatever
 * the project's online evaluations editor flag says, and a retired id asks the judge it became.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { EvaluatorMissingFieldError } from "@langwatch/evaluation-contract";
import {
  findEvaluatorDefinitions,
  type RagasJudge,
  ragasJudgesOf,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import { callResultOf, sentFieldsOf } from "../../../rules/evaluation-llm-judge-call.rules.ts";
import { missingRequiredFieldsOf } from "../../../rules/evaluation-required-fields.rules.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";
import type { EvaluationLlmJudgeService } from "./evaluation-llm-judge.service.ts";
import {
  type EvaluationRetiredEvaluatorDeps,
  EvaluationRetiredEvaluatorService,
} from "./evaluation-retired-evaluator.service.ts";

type EvaluationModelJudgeDeps = EvaluationRetiredEvaluatorDeps &
  Readonly<{
    /** Absent on a process that runs no LLM judge. */
    llmJudge?:
      | Pick<
          EvaluationLlmJudgeService,
          "assertModelEnabled" | "judge" | "isOn" | "isLangevalsAzure"
        >
      | undefined;
  }>;

export class EvaluationModelJudgeService {
  static create(deps: EvaluationModelJudgeDeps): EvaluationModelJudgeService {
    return new EvaluationModelJudgeService(deps);
  }

  private readonly retired: EvaluationRetiredEvaluatorService;

  private constructor(private readonly deps: EvaluationModelJudgeDeps) {
    this.retired = EvaluationRetiredEvaluatorService.create(deps);
  }

  /** The judge a run's check asks: one, or none for a check that is not answered here. */
  judgesOf({ evaluatorType, settings }: RunEvaluationParams): RagasJudge[] {
    return ragasJudgesOf({ evaluatorType, settings });
  }

  /**
   * The run answered by the judge its evaluator's id means (ADR-286), or as it is by any other.
   * Langevals answers one on an Azure model, or the judge a retired one became there (ADR-292).
   */
  async answer({
    run,
    runAtLangevals,
    runEvaluator,
  }: {
    run: RunEvaluationParams;
    runAtLangevals: (run: RunEvaluationParams) => Promise<SingleEvaluationResult>;
    runEvaluator: (run: RunEvaluationParams) => Promise<SingleEvaluationResult>;
  }): Promise<SingleEvaluationResult> {
    const { retired } = this;
    const lookup = retired.chatModelsOf(run.projectId);
    const [sent] = await retired.langevalsRunsOf(run, lookup);
    if (sent) return runAtLangevals(sent);
    const [judge] = this.judgesOf(run);
    if (judge) return this.run({ judge, run });
    const runJudge = async (asked: RunEvaluationParams) => {
      const [moved] = asked === run ? [] : await retired.langevalsRunsOf(asked, lookup);
      return moved ? runAtLangevals(moved) : runEvaluator(asked);
    };
    return retired.answer({ run, ...lookup, runEvaluator: runJudge });
  }

  /**
   * The judge's verdict. A run without a field the check requires is refused before any model is
   * asked, so it costs nothing; what a saved check skips, the judge's own settings skip.
   */
  async run({
    judge: { engine, settings },
    run: { projectId, evaluatorType, data, monitor, trace, signal, onlineEvaluation, ...rest },
  }: {
    judge: RagasJudge;
    run: RunEvaluationParams;
  }): Promise<SingleEvaluationResult> {
    const { llmJudge } = this.deps;
    if (!llmJudge) throw new Error("This process runs no LLM judge");
    const sent = sentFieldsOf(data.data);
    assertRequiredFields({ evaluatorType, data: sent });
    await llmJudge.assertModelEnabled({ projectId, settings });
    const result = await llmJudge.judge({
      projectId,
      evaluatorType,
      engine,
      settings,
      data: sent,
      queued: monitor?.queued === true,
      ...(monitor?.id === undefined ? {} : { monitorId: monitor.id }),
      signal,
      onlineEvaluation,
      droppedCategories: rest.droppedCategories ?? trace?.privacy?.droppedCategories ?? [],
    });
    return monitor ? result : callResultOf(result);
  }
}

function assertRequiredFields({
  evaluatorType,
  data,
}: {
  evaluatorType: string;
  data: Record<string, unknown>;
}): void {
  const [definition] = findEvaluatorDefinitions(evaluatorType);
  if (!definition) return;
  const [missing] = missingRequiredFieldsOf({ requiredFields: definition.requiredFields, data });
  if (missing) throw new EvaluatorMissingFieldError(missing, definition.name);
}
