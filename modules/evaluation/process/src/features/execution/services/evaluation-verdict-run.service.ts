import type { RunEvaluatorInput } from "@langwatch/evaluation-contract";
import {
  type CodeEvaluatorConfig,
  type EvaluatorEngine,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import type { JudgeTraceMedia } from "../../../rules/evaluation-judge-media-scan.rules.ts";
import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import type { EvaluationMonitorLookupService } from "../../monitors/services/evaluation-monitor-lookup.service.ts";
import type { EvaluationExecutionService } from "./evaluation-execution.service.ts";

/** The monitor id an unsaved draft runs under: no monitor holds it, so nothing is kept for it. */
export const DRAFT_MONITOR_ID = "online-evaluation-draft";

type EvaluationVerdictRunDeps = Readonly<{
  execution: Pick<EvaluationExecutionService, "executeForData">;
  /** Dates a draft of PII detection by the evaluation it edits; absent, by its evaluator. */
  monitors?: Pick<EvaluationMonitorLookupService, "findPiiDateOf"> | undefined;
}>;

/**
 * Runs one evaluator over a caller's data, the evaluate API and guardrails alike, and applies the
 * failing answers of the judge engine the call names, as an online run does (ADR-238).
 */
export class EvaluationVerdictRunService {
  private constructor(private readonly deps: EvaluationVerdictRunDeps) {}

  static create(deps: EvaluationVerdictRunDeps): EvaluationVerdictRunService {
    return new EvaluationVerdictRunService(deps);
  }

  async runEvaluation(input: RunEvaluatorInput): Promise<SingleEvaluationResult> {
    const { verdictEngine, ...run } = input;
    const result = await this.deps.execution.executeForData(run);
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
      /** The files of the trace's input and output, which its captured text leaves out. */
      traceMedia?: JudgeTraceMedia | undefined;
      /** The saved evaluation the draft edits. */
      monitorId?: string | undefined;
    },
  ): Promise<SingleEvaluationResult> {
    const { engine, monitorId, ...run } = input;
    const { projectId, evaluatorType } = run;
    const isDated = monitorId !== undefined && evaluatorType === PII_DETECTION_EVALUATOR;
    const dated = isDated ? await this.deps.monitors?.findPiiDateOf({ projectId, monitorId }) : {};
    const monitor = { id: DRAFT_MONITOR_ID, isGuardrail: false, isThreadLevel: false, engine };
    const result = await this.deps.execution.executeForData({ ...run, ...dated, monitor });
    return failOnApplied({ engine, result });
  }
}
