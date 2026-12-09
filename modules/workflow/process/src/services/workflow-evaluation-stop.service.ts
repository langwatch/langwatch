import { createLogger } from "@langwatch/observability";
import type { StudioClientEvent } from "@langwatch/workflow-contract";

import type { WorkflowEvaluationStopRepository } from "../repositories/workflow-evaluation-stop.repository.ts";

const logger = createLogger("langwatch:workflows:evaluation-stop");

/** How long a stop store call may take; the shared Redis client waits forever while it is down. */
const STOP_STORE_DEADLINE_MS = 500;

/** What a dispatch carries that a stop reads or arms. */
type StopArmable = Readonly<{
  projectId: string;
  event: StudioClientEvent;
  isAborted?: () => Promise<boolean>;
}>;

/**
 * A Studio evaluation's Stop, wherever it lands: the stop is recorded where every replica sees
 * it, and the replica streaming the run reads it and closes its request, which cancels the rows
 * on the engine that runs them (specs/nlp-go/studio-evaluation-run.feature).
 */
export class WorkflowEvaluationStopService {
  static create(input: { stops: WorkflowEvaluationStopRepository }): WorkflowEvaluationStopService {
    return new WorkflowEvaluationStopService(input.stops);
  }

  private constructor(private readonly stops: WorkflowEvaluationStopRepository) {}

  /** The event's dispatch, after recording the stop it carries or arming its run's stop check. */
  async armed<Input extends StopArmable>(
    input: Input,
  ): Promise<Input & Pick<StopArmable, "isAborted">> {
    const { projectId, event } = input;
    if (event.type === "stop_evaluation_execution") {
      await this.record({ projectId, runId: event.payload.run_id });
      return input;
    }
    if (event.type !== "execute_evaluation") return input;

    const run = { projectId, runId: event.payload.run_id };
    const ownCheck = input.isAborted;
    return {
      ...input,
      isAborted: async () => (ownCheck !== undefined && (await ownCheck())) || this.isStopped(run),
    };
  }

  /** A stop that cannot be recorded still goes to the engine, which closes the run. */
  private async record(run: { projectId: string; runId: string }): Promise<void> {
    const recorded = this.stops.requestStop(run).then(
      () => true,
      (error: unknown) => {
        logger.warn({ error, ...run }, "evaluation stop failed to record");
        return false;
      },
    );
    if (!(await withinDeadline(recorded, false))) {
      logger.warn(run, "evaluation stop not recorded; only its engine will see it");
    }
  }

  /** A store that fails or does not answer in time reads as not stopped. */
  private isStopped(run: { projectId: string; runId: string }): Promise<boolean> {
    return withinDeadline(
      this.stops.isStopped(run).catch(() => false),
      false,
    );
  }
}

/** The work's answer, or the fallback once the deadline passes. */
async function withinDeadline<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), STOP_STORE_DEADLINE_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
