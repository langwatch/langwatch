import type {
  CodeEvaluatorConfig,
  ExactCheckRun,
  ExactCheckType,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";
import type {
  StudioClientEvent,
  WorkflowApi,
  WorkflowRunAnswer,
} from "@langwatch/workflow-contract";

import { codeEngineFailureOf, codeEngineResultOf } from "../rules/evaluator-code-engine.rules.ts";
import {
  exactCheckFailureKindOf,
  exactCheckUnavailableResultOf,
  isEngineNotConfigured,
} from "../rules/evaluator-exact-check.rules.ts";
import type { EvaluatorCodeExecution } from "./evaluator-code-execution.service.ts";
import { EvaluatorCodeService } from "./evaluator-code.service.ts";

const TRACE_KSUID_KIND = "exactchecktrace";
const WORKFLOW_KSUID_KIND = "exactcheckworkflow";

type ExactCheckExecution = ExactCheckRun & {
  evaluatorType: ExactCheckType;
  data: Record<string, unknown>;
};

type ExactCheckOptions = Readonly<{
  workflows: Pick<WorkflowApi, "executeFixedProgramSync">;
  codeExecution: EvaluatorCodeExecution;
  generateId: (kind: string) => string;
}>;

/**
 * An exact check as the Python program of its settings, on the code engine (ADR-287). The program
 * is ours, so its run is prepared with no key, no project secret and no trace.
 */
export class EvaluatorExactCheckService {
  static create(options: ExactCheckOptions): EvaluatorExactCheckService {
    return new EvaluatorExactCheckService(options);
  }

  private constructor(private readonly options: ExactCheckOptions) {}

  async execute(input: ExactCheckExecution): Promise<SingleEvaluationResult> {
    const program = exactCheckProgramOf(input);
    if (program.kind === "refused") return exactCheckUnavailableResultOf("settings_not_accepted");

    let answer: WorkflowRunAnswer;
    try {
      answer = await this.#run({ input, config: program.config });
    } catch (error) {
      if (!isEngineNotConfigured(error)) throw error;
      return exactCheckUnavailableResultOf("engine_not_configured");
    }
    if (answer.status === "success") return codeEngineResultOf(answer.result ?? {});

    const kind = exactCheckFailureKindOf(answer.error);
    if (kind !== "ran") return exactCheckUnavailableResultOf(kind);
    return codeEngineFailureOf({ error: answer.error, timeoutMs: input.timeoutMs });
  }

  #run({
    input,
    config,
  }: {
    input: ExactCheckExecution;
    config: CodeEvaluatorConfig;
  }): Promise<WorkflowRunAnswer> {
    const fields = config.inputs.map(({ identifier }) => [
      identifier,
      input.data[identifier] ?? "",
    ]);
    const event: StudioClientEvent = {
      type: "execute_flow",
      payload: {
        trace_id: this.options.generateId(TRACE_KSUID_KIND),
        workflow: EvaluatorCodeService.buildDsl({
          name: input.evaluatorType,
          config,
          workflowId: this.options.generateId(WORKFLOW_KSUID_KIND),
          timeoutMs: input.timeoutMs,
        }),
        inputs: [Object.fromEntries(fields)],
        manual_execution_mode: false,
        do_not_trace: true,
        run_evaluations: false,
        origin: "evaluation",
      },
    };
    const { projectId, signal } = input;
    const run = { projectId, event, ...(signal ? { signal } : {}) };
    if (input.isGuardrail) {
      return this.options.workflows.executeFixedProgramSync({ ...run, origin: "evaluation" });
    }
    return this.options.codeExecution.execute({ ...run, causalityDepth: 0 });
  }
}
