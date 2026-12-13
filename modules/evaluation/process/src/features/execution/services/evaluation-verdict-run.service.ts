import type { RunEvaluatorInput } from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import type { EvaluationExecutionService } from "./evaluation-execution.service.ts";

/**
 * Runs one evaluator over a caller's data, the evaluate API and guardrails alike, and applies the
 * failing answers of the judge engine the call names, as an online run does (ADR-238).
 */
export class EvaluationVerdictRunService {
  private constructor(
    private readonly execution: Pick<EvaluationExecutionService, "executeForData">,
  ) {}

  static create(input: {
    execution: Pick<EvaluationExecutionService, "executeForData">;
  }): EvaluationVerdictRunService {
    return new EvaluationVerdictRunService(input.execution);
  }

  async runEvaluation(input: RunEvaluatorInput): Promise<SingleEvaluationResult> {
    const { verdictEngine, ...run } = input;
    const result = await this.execution.executeForData(run);
    return failOnApplied({ engine: verdictEngine, result });
  }
}
