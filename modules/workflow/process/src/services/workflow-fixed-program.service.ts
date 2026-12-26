import {
  type StudioClientEvent,
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
  type WorkflowRunAnswer,
  type WorkflowRunOrigin,
} from "@langwatch/workflow-contract";

import type { WorkflowStudioSyncService } from "./workflow-studio-sync.service.ts";

/** The node error type for code that never started, because too many runs were in progress. */
const CODE_RUNNER_BUSY = "code_runner_busy";
const PAYLOAD_TOO_LARGE_STATUS = 413;

type StudioSync = Pick<WorkflowStudioSyncService, "execute">;

/**
 * Runs a program LangWatch wrote on the shared engine, which is always up, so it never waits for a
 * project's own function to be created or updated. That function takes the run when the shared
 * engine does not: the program only computes, so a second start does no harm (ADR-287).
 */
export class WorkflowFixedProgramService {
  static create(options: {
    /** Absent where every project already runs on one engine. */
    shared?: StudioSync | undefined;
    project: StudioSync;
  }): WorkflowFixedProgramService {
    return new WorkflowFixedProgramService(options);
  }

  private constructor(
    private readonly options: { shared?: StudioSync | undefined; project: StudioSync },
  ) {}

  async execute(input: {
    projectId: string;
    event: StudioClientEvent;
    origin: WorkflowRunOrigin;
    signal?: AbortSignal;
  }): Promise<WorkflowRunAnswer> {
    refuseCustomerRun(input.event);
    const { shared, project } = this.options;
    if (!shared) return project.execute(input);
    try {
      const answer = await shared.execute(input);
      if (answer.error?.type !== CODE_RUNNER_BUSY) return answer;
    } catch (error) {
      if (input.signal?.aborted || isFinal(error)) throw error;
    }
    return project.execute(input);
  }
}

/** A customer's run always carries its project's key or secrets, and must not share an engine. */
function refuseCustomerRun(event: StudioClientEvent): void {
  const workflow = event.type === "execute_flow" ? event.payload.workflow : undefined;
  if (workflow && !("api_key" in workflow) && !("secrets" in workflow)) return;
  throw new Error("Only a program LangWatch wrote, with no project key or secret, may run here");
}

/** A failure the project's own function would answer too, or would answer too late. */
const isFinal = (error: unknown): boolean =>
  error instanceof WorkflowExecutionTimedOutError ||
  (error instanceof WorkflowExecutionFailedError &&
    error.meta.upstreamStatus === PAYLOAD_TOO_LARGE_STATUS);
