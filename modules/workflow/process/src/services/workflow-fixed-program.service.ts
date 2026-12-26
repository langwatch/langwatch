import {
  type FixedProgram,
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { fixedProgramEventOf } from "@langwatch/workflow-contract/code-evaluator-run";

import type { WorkflowStudioSyncService } from "./workflow-studio-sync.service.ts";

/** The node error type for code that never started, because too many runs were in progress. */
const CODE_RUNNER_BUSY = "code_runner_busy";
const PAYLOAD_TOO_LARGE_STATUS = 413;

const TRACE_KSUID_KIND = "fixedprogramtrace";
const WORKFLOW_KSUID_KIND = "fixedprogramworkflow";

type StudioSync = Pick<WorkflowStudioSyncService, "execute">;
type WorkflowFixedProgramOptions = Readonly<{
  /** Absent where every project already runs on one engine. */
  shared?: StudioSync | undefined;
  project: StudioSync;
  generateId: (kind: string) => string;
}>;

/**
 * Runs a program LangWatch wrote on the shared engine, which is always up, so it never waits for a
 * project's own function. That function takes the run when the shared engine does not. The run is
 * built here, so nothing but the program can reach the engine all projects share (ADR-287).
 */
export class WorkflowFixedProgramService {
  static create(options: WorkflowFixedProgramOptions): WorkflowFixedProgramService {
    return new WorkflowFixedProgramService(options);
  }

  private constructor(private readonly options: WorkflowFixedProgramOptions) {}

  async execute({
    program,
    ...held
  }: {
    projectId: string;
    program: FixedProgram;
    signal?: AbortSignal;
  }): Promise<WorkflowRunAnswer> {
    const { shared, project, generateId } = this.options;
    const event = fixedProgramEventOf({
      program,
      traceId: generateId(TRACE_KSUID_KIND),
      workflowId: generateId(WORKFLOW_KSUID_KIND),
    });
    const run = { ...held, event, origin: "evaluation" } as const;
    if (!shared) return project.execute(run);
    try {
      const answer = await shared.execute(run);
      if (answer.error?.type !== CODE_RUNNER_BUSY) return answer;
    } catch (error) {
      if (held.signal?.aborted || isFinal(error)) throw error;
    }
    return project.execute(run);
  }
}

/** A failure the project's own function would answer too, or would answer too late. */
const isFinal = (error: unknown): boolean =>
  error instanceof WorkflowExecutionTimedOutError ||
  (error instanceof WorkflowExecutionFailedError &&
    error.meta.upstreamStatus === PAYLOAD_TOO_LARGE_STATUS);
