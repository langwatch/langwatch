import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import {
  CODE_EVALUATOR_CHECK_PREFIX,
  CODE_EVALUATOR_ERROR_TYPE,
  codeEvaluatorConfigSchema,
  codeEvaluatorOutputFields,
  EvaluatorNotFoundError,
  EvaluatorVersionNotFoundError,
  evaluatorFailureLogFieldsOf,
  type CodeEvaluatorConfig,
  type CodeEvaluatorExecutionInput,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger, type Logger } from "@langwatch/observability";
import { wholeTimerMs } from "@langwatch/time";
import {
  type WorkflowApi,
  type Code,
  type End,
  type Entry,
  type Field,
  LATEST_SPEC_VERSION,
  type StudioWorkflow,
  type StudioClientEvent,
  type WorkflowRunAnswer,
  WorkflowExecutionTimedOutError,
} from "@langwatch/workflow-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import {
  codeEngineFailureOf,
  codeEngineResultOf,
  codeRunFailureOf,
  codeVariablesMissingResultOf,
  missingCodeVariablesOf,
  thrownRunDetailsOf,
} from "../rules/evaluator-code-engine.rules.ts";
import type { EvaluatorCodeExecution } from "./evaluator-code-execution.service.ts";

const defaultLogger = createLogger("langwatch:evaluators:code");

const outputFields: Field[] = codeEvaluatorOutputFields.map((field) => ({
  ...field,
  type: field.type as Field["type"],
}));

const stripValues = (fields: CodeEvaluatorConfig["inputs"]): Field[] =>
  fields.map(({ identifier, type }) => ({
    identifier,
    type: type as Field["type"],
  }));

/** The ksuid kinds a code evaluator run mints an ad hoc trace and workflow id under. */
const TRACE_KSUID_KIND = "codeevaluatortrace";
const WORKFLOW_KSUID_KIND = "codeevaluatorworkflow";

/** What a run of code no evaluator holds yet is named in its one-node graph. */
const UNSAVED_CODE_NAME = "Unsaved code";

function formatInputValue(value: unknown): string {
  if (value === null || value === void 0) return "";
  if (typeof value === "string") return value;

  return JSON.stringify(value);
}

/** A pending run key is a wait, not a verdict, where the caller retries it itself. */
function isRetriedByCaller({
  input,
  error,
}: {
  input: CodeEvaluatorExecutionInput;
  error: unknown;
}): boolean {
  if (input.waitForPendingGrant !== false) return false;
  return AuthzGrantNotConfirmedError.is(error) && error.retryable;
}

/**
 * Why a run threw. The code's own errors come back as answers, so what throws is a missing
 * evaluator or ours; a caller that stopped waiting and a refusal of the project's name no cause.
 */
function deriveThrownCause({
  input,
  error,
}: {
  input: CodeEvaluatorExecutionInput;
  error: unknown;
}): string | undefined {
  if (error instanceof EvaluatorNotFoundError) return "evaluator_not_found";
  if (error instanceof EvaluatorVersionNotFoundError) return "evaluator_not_found";
  if (error instanceof WorkflowExecutionTimedOutError) return "evaluator_timeout";
  if (input.signal?.aborted) return undefined;
  if (HandledError.isHandled(error) && error.fault === "customer") return undefined;
  return "evaluator_internal_error";
}

/** A run that threw, as the error result recorded, with its cause. */
function thrownRunResultOf(run: {
  input: CodeEvaluatorExecutionInput;
  error: unknown;
}): SingleEvaluationResult {
  const { error } = run;
  const reason = deriveThrownCause(run);
  const failed: SingleEvaluationResult & { reason?: string } = {
    status: "error",
    details: thrownRunDetailsOf(error),
    error_type: CODE_EVALUATOR_ERROR_TYPE,
    traceback: [error instanceof Error ? (error.stack ?? "") : ""],
    ...(reason ? { reason } : {}),
  };
  return failed;
}

export class EvaluatorCodeService {
  static create(options: {
    repository: EvaluatorRepository;
    workflows: WorkflowApi;
    codeExecution: EvaluatorCodeExecution;
    generateId: (kind: string) => string;
    logger?: Pick<Logger, "warn" | "error">;
  }): EvaluatorCodeService {
    return new EvaluatorCodeService({ logger: defaultLogger, ...options });
  }

  private constructor(
    private readonly options: {
      repository: EvaluatorRepository;
      workflows: WorkflowApi;
      codeExecution: EvaluatorCodeExecution;
      generateId: (kind: string) => string;
      logger: Pick<Logger, "warn" | "error">;
    },
  ) {}

  async execute(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    try {
      input.signal?.throwIfAborted();
      const { name, config } = await this.codeToRun(input);
      const { engineRun } = input;
      const missing = engineRun
        ? missingCodeVariablesOf({ inputs: config.inputs, data: input.data })
        : [];
      if (missing.length > 0) return codeVariablesMissingResultOf(missing);

      const answer = await this.run({ input, name, config });
      if (engineRun) {
        if (answer.status !== "success") {
          return codeEngineFailureOf({ error: answer.error, timeoutMs: engineRun.timeoutMs });
        }
        return codeEngineResultOf(answer.result ?? {});
      }
      if (answer.status !== "success") {
        return codeRunFailureOf(answer.error);
      }

      return {
        ...this.coerceResult(answer.result ?? {}),
        status: "processed",
      };
    } catch (error) {
      if (isRetriedByCaller({ input, error })) throw error;
      this.logFailure({ input, error });
      return thrownRunResultOf({ input, error });
    }
  }

  /** A run that threw: at error, unless its caller had already stopped waiting. */
  private logFailure({
    input,
    error,
  }: {
    input: CodeEvaluatorExecutionInput;
    error: unknown;
  }): void {
    const fields = evaluatorFailureLogFieldsOf({
      error,
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      evaluatorType: `${CODE_EVALUATOR_CHECK_PREFIX}${input.evaluatorId}`,
      engine: { kind: "code" },
    });
    const level = input.signal?.aborted ? "warn" : "error";
    this.options.logger[level](fields, "Code evaluator run failed");
  }

  /** The code's one-node graph run in the engine's sandbox, its declared variables as inputs. */
  private async run({
    input,
    name,
    config,
  }: {
    input: CodeEvaluatorExecutionInput;
    name: string;
    config: CodeEvaluatorConfig;
  }): Promise<WorkflowRunAnswer> {
    const inputs = Object.fromEntries(
      config.inputs.map(({ identifier }) => [identifier, formatInputValue(input.data[identifier])]),
    );
    const event: StudioClientEvent = {
      type: "execute_flow",
      payload: {
        trace_id: input.traceId ?? this.options.generateId(TRACE_KSUID_KIND),
        workflow: EvaluatorCodeService.buildDsl({
          name,
          config,
          workflowId: this.options.generateId(WORKFLOW_KSUID_KIND),
          ...(input.engineRun ? { timeoutMs: input.engineRun.timeoutMs } : {}),
        }),
        inputs: [inputs],
        manual_execution_mode: false,
        // Without a parent link the engine mints a fresh trace id, and the
        // evaluator's spans become a separate evaluation-origin trace that
        // flows back through the pipeline as customer traffic (#8192).
        do_not_trace: input.parentTrace === undefined,
        run_evaluations: false,
        origin: "evaluation",
      },
    };
    const enriched = await this.options.workflows.enrichStudioEvent({
      event,
      projectId: input.projectId,
      principal: input.principal,
      ...(input.waitForPendingGrant === false ? { waitForPendingGrant: false } : {}),
    });
    input.signal?.throwIfAborted();
    return this.options.codeExecution.execute({
      projectId: input.projectId,
      event: enriched,
      causalityDepth: input.parentCausalityDepth ?? 0,
      ...(input.parentTrace ? { parentTrace: input.parentTrace } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.answerWithinMs === undefined
        ? {}
        : { timeoutMs: wholeTimerMs(input.answerWithinMs) }),
      ...(input.waitForPendingGrant === false ? { isBackground: true } : {}),
    });
  }

  /** The unsaved code the run carries, or the saved evaluator's at the version asked. */
  private async codeToRun(
    input: CodeEvaluatorExecutionInput,
  ): Promise<{ name: string; config: CodeEvaluatorConfig }> {
    if (input.unsaved) {
      return { name: UNSAVED_CODE_NAME, config: codeEvaluatorConfigSchema.parse(input.unsaved) };
    }
    const evaluator = await this.atVersion(input);
    if (evaluator.type !== "code") throw new EvaluatorNotFoundError(input.evaluatorId);
    return { name: evaluator.name, config: codeEvaluatorConfigSchema.parse(evaluator.config) };
  }

  /** The row at the asked version, so the code that runs is the version the run records. */
  private async atVersion(
    input: CodeEvaluatorExecutionInput,
  ): Promise<{ name: string; type: string; config: unknown }> {
    const { evaluatorId, projectId, version } = input;
    // An archived evaluator runs nothing, whichever of its version rows is asked for.
    const latest = await this.options.repository.findById({ id: evaluatorId, projectId });
    if (!latest) throw new EvaluatorNotFoundError(evaluatorId);
    if (typeof version !== "number") return latest;
    const row = await this.options.repository.findVersion({ projectId, evaluatorId, version });
    if (!row) throw new EvaluatorVersionNotFoundError({ evaluatorId, version });
    return row;
  }

  private coerceResult(result: Record<string, unknown>): Record<string, unknown> {
    const coerced = { ...result };
    if (
      "score" in coerced &&
      (typeof coerced.score === "number" || typeof coerced.score === "string")
    ) {
      const score = Number.parseFloat(`${coerced.score}`);
      coerced.score = Number.isNaN(score) ? 0 : score;
    }

    if (
      "passed" in coerced &&
      (typeof coerced.passed === "boolean" || typeof coerced.passed === "string")
    ) {
      coerced.passed = coerced.passed === true || `${coerced.passed}` === "true";
    }

    return coerced;
  }

  /** Builds the ephemeral entry-code-end workflow used by code evaluators. */
  static buildDsl(input: {
    name: string;
    config: CodeEvaluatorConfig;
    workflowId: string;
    /** Asks the engine to stop the code sooner than its own ceiling; it never buys more time. */
    timeoutMs?: number;
  }): StudioWorkflow {
    const entryNode = {
      id: "entry",
      type: "entry",
      position: { x: 0, y: 0 },
      data: {
        name: "Entry",
        outputs: stripValues(input.config.inputs),
        entry_selection: "first",
        train_size: 1,
        test_size: 0,
        seed: 42,
      } as Entry,
    };
    const codeNode = {
      id: "code_evaluator",
      type: "code",
      position: { x: 300, y: 0 },
      data: {
        name: input.name,
        cls: "Code",
        inputs: stripValues(input.config.inputs),
        outputs: [],
        parameters: [
          { identifier: "code", type: "code", value: input.config.code },
          ...(input.timeoutMs === undefined
            ? []
            : [{ identifier: "timeout_ms", type: "int", value: input.timeoutMs }]),
        ],
      } as Code,
    };
    const endNode = {
      id: "end",
      type: "end",
      position: { x: 600, y: 0 },
      data: {
        name: "End",
        behave_as: "evaluator",
        inputs: stripValues(outputFields),
      } as End,
    };

    return {
      spec_version: LATEST_SPEC_VERSION,
      workflow_id: input.workflowId,
      name: input.name,
      icon: "🧩",
      description: "Code evaluator execution",
      version: "1.0",
      template_adapter: "default",
      enable_tracing: true,
      nodes: [entryNode, codeNode, endNode] as StudioWorkflow["nodes"],
      edges: [
        ...input.config.inputs.map(({ identifier }) => ({
          id: `entry_to_code_${identifier}`,
          source: "entry",
          sourceHandle: `outputs.${identifier}`,
          target: "code_evaluator",
          targetHandle: `inputs.${identifier}`,
          type: "default",
        })),
        ...outputFields.map(({ identifier }) => ({
          id: `code_to_end_${identifier}`,
          source: "code_evaluator",
          sourceHandle: `outputs.${identifier}`,
          target: "end",
          targetHandle: `inputs.${identifier}`,
          type: "default",
        })),
      ],
      state: {},
    };
  }
}
