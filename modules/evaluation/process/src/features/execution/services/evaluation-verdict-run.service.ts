import type { RunEvaluatorInput } from "@langwatch/evaluation-contract";
import type {
  CodeEvaluatorConfig,
  EvaluatorEngine,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import type { JudgeTraceMedia } from "../../../rules/evaluation-judge-media-scan.rules.ts";
import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import type { EvaluationExecutionService } from "./evaluation-execution.service.ts";

/** The monitor id an unsaved draft runs under: no monitor holds it, so nothing is kept for it. */
export const DRAFT_MONITOR_ID = "online-evaluation-draft";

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

  /**
   * An unsaved online evaluation's run: handed its engine as an online run is handed the resolved
   * version's, so the TypeScript judge, decision questions and code checks apply (ADR-244).
   */
  async runDraft(
    input: Omit<RunEvaluatorInput, "verdictEngine" | "guardrailDirection"> & {
      engine: EvaluatorEngine | null;
      /** The code as the member edited it, run in place of a saved version's. */
      unsavedCode?: CodeEvaluatorConfig | undefined;
      /** The content the trace lost at ingestion, which a check must not read as clean. */
      droppedCategories?: string[] | undefined;
      /** The trace's own system instructions, which the LLM judge reads as context. */
      systemInstructions?: string | undefined;
      /** The trace the data was read from, which an agent judge's tools read. */
      traceId?: string | undefined;
      /** The files of the trace's input and output, which its captured text leaves out. */
      traceMedia?: JudgeTraceMedia | undefined;
    },
  ): Promise<SingleEvaluationResult> {
    const { engine, ...run } = input;
    const monitor = { id: DRAFT_MONITOR_ID, isGuardrail: false, isThreadLevel: false, engine };
    const result = await this.execution.executeForData({ ...run, monitor });
    return failOnApplied({ engine, result });
  }
}
