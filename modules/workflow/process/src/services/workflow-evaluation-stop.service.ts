import { createLogger } from "@langwatch/observability";
import type { StudioClientEvent } from "@langwatch/workflow-contract";

import type { WorkflowEvaluationStopRepository } from "../repositories/workflow-evaluation-stop.repository.ts";

const logger = createLogger("langwatch:workflows:evaluation-stop");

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
  async armed<Input extends StopArmable>(input: Input): Promise<Input> {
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
      isAborted: async () =>
        (ownCheck !== undefined && (await ownCheck())) || this.stops.isStopped(run),
    };
  }

  /** A stop that cannot be recorded still goes to the engine, which closes the run. */
  private async record(run: { projectId: string; runId: string }): Promise<void> {
    try {
      await this.stops.requestStop(run);
    } catch (error) {
      logger.warn({ error, ...run }, "evaluation stop not recorded; only its engine will see it");
    }
  }
}
