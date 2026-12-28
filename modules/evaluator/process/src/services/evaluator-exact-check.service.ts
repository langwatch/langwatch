import type {
  CodeEvaluatorConfig,
  ExactCheckRun,
  ExactCheckType,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";
import {
  isWorkflowEngineMissing,
  type WorkflowApi,
  WorkflowEngineNotConfiguredError,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { fixedProgramEventOf } from "@langwatch/workflow-contract/code-evaluator-run";

import { codeEngineFailureOf, codeEngineResultOf } from "../rules/evaluator-code-engine.rules.ts";
import { directAnswerOf } from "../rules/evaluator-direct-check.rules.ts";
import {
  exactCheckFailureKindOf,
  exactCheckUnavailableResultOf,
} from "../rules/evaluator-exact-check.rules.ts";
import type { EvaluatorCodeExecution } from "./evaluator-code-execution.service.ts";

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
 * An exact check as the Python program of its settings (ADR-287). This process answers the programs
 * it knows; the code engine runs the others with no key, no project secret and no trace.
 */
export class EvaluatorExactCheckService {
  static create(options: ExactCheckOptions): EvaluatorExactCheckService {
    return new EvaluatorExactCheckService(options);
  }

  private constructor(private readonly options: ExactCheckOptions) {}

  async execute(input: ExactCheckExecution): Promise<SingleEvaluationResult> {
    const program = exactCheckProgramOf(input);
    if (program.kind === "refused") return exactCheckUnavailableResultOf("settings_not_accepted");

    const direct = directAnswerOf({ config: program.config, data: input.data });
    if (direct.kind === "answered") return codeEngineResultOf(direct.answer);
    if (input.isDirectOnly) return exactCheckUnavailableResultOf("no_time_for_the_sandbox");

    let answer: WorkflowRunAnswer;
    try {
      answer = await this.#run({ input, config: program.config });
    } catch (error) {
      if (!isWorkflowEngineMissing(error)) throw error;
      // A name that did not resolve may resolve in a moment, so a queued run tries it again.
      if (input.isBackground && !(error instanceof WorkflowEngineNotConfiguredError)) throw error;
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
    const { projectId, evaluatorType: name, data, timeoutMs, signal } = input;
    const program = { name, config, data, timeoutMs };
    const held = { projectId, ...(signal ? { signal } : {}) };
    if (input.isGuardrail) {
      return this.options.workflows.executeFixedProgramSync({ ...held, program });
    }
    const event = fixedProgramEventOf({
      program,
      traceId: this.options.generateId(TRACE_KSUID_KIND),
      workflowId: this.options.generateId(WORKFLOW_KSUID_KIND),
    });
    return this.options.codeExecution.execute({
      ...held,
      event,
      causalityDepth: 0,
      ...(input.isBackground ? { isBackground: true } : {}),
    });
  }
}
