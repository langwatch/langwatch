/** Customer code evaluator on NLP engine; dispatch uses Studio path for trace consistency. */
import type {
  StudioClientEvent,
  WorkflowApi,
  WorkflowRunAnswer,
} from "@langwatch/workflow-contract";

/** The one workflow operation a code evaluator's run needs. */
type EvaluatorStudioRunner = Pick<WorkflowApi, "executeStudioEventSync">;

/** Where a code evaluator's one-node graph runs; an engine refusal throws a handled error. */
export interface EvaluatorCodeExecution {
  execute(input: {
    projectId: string;
    event: StudioClientEvent;
    causalityDepth: number;
    parentTrace?: { traceId: string; parentSpanId: string };
    signal?: AbortSignal;
    /** How long the caller waits for the answer; absent, the engine call's default deadline. */
    timeoutMs?: number;
    /** Nobody waits for the run, so its code starts after the runs somebody waits for. */
    isBackground?: boolean;
  }): Promise<WorkflowRunAnswer>;
}

export class EvaluatorCodeExecutionService implements EvaluatorCodeExecution {
  static create({
    workflows,
  }: {
    workflows: EvaluatorStudioRunner;
  }): EvaluatorCodeExecutionService {
    return new EvaluatorCodeExecutionService(workflows);
  }

  private constructor(private readonly workflows: EvaluatorStudioRunner) {}

  execute(input: {
    projectId: string;
    event: StudioClientEvent;
    causalityDepth: number;
    parentTrace?: { traceId: string; parentSpanId: string };
    signal?: AbortSignal;
    timeoutMs?: number;
    isBackground?: boolean;
  }): Promise<WorkflowRunAnswer> {
    return this.workflows.executeStudioEventSync({
      projectId: input.projectId,
      event: input.event,
      origin: "evaluation",
      causalityDepth: input.causalityDepth,
      ...(input.parentTrace ? { parentTrace: input.parentTrace } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      ...(input.isBackground ? { isBackground: true } : {}),
    });
  }
}
