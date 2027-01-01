import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import {
  isWorkflowRunnerStarting,
  WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS,
  type ExecuteSyncRelayEvent,
} from "@langwatch/workflow-contract";

import type { WorkflowNlpRuntime } from "../app/workflow.app.ts";
import {
  NlpInvokeAbortedError,
  NlpInvokeTimeoutError,
} from "../channels/workflow-nlp-lambda.channel.ts";

const logger = createLogger("langwatch:workflows:execute-sync-relay");

/** A queued turn has no one to try it again, so it waits up to three minutes for the runner. */
const RUNNER_STARTING_PATIENCE_MS = 180_000;

type Wait = (ms: number) => Promise<void>;

/**
 * Runs a scenario child's turn on its project's own engine and answers the engine's status and
 * body unchanged: the child's adapters classify every failure from exactly those two values.
 * No causality depth (it would stop ON_MESSAGE monitors) and no parent trace (`do_not_trace`).
 */
export class WorkflowExecuteSyncRelayService {
  static create(options: {
    runtime: WorkflowNlpRuntime;
    turnCeilingMs: number;
    wait?: Wait | undefined;
    now?: (() => number) | undefined;
  }): WorkflowExecuteSyncRelayService {
    return new WorkflowExecuteSyncRelayService(options);
  }

  private constructor(
    private readonly options: {
      runtime: WorkflowNlpRuntime;
      turnCeilingMs: number;
      wait?: Wait | undefined;
      now?: (() => number) | undefined;
    },
  ) {}

  async relay({
    projectId,
    event,
    signal,
  }: {
    projectId: string;
    event: ExecuteSyncRelayEvent;
    signal: AbortSignal;
  }): Promise<Response> {
    try {
      const answer = await this.dispatchOnceStarted({ projectId, event, signal });
      return new Response(await answer.text(), { status: answer.status });
    } catch (error) {
      if (error instanceof NlpInvokeTimeoutError) {
        logger.warn({ projectId }, "scenario execute_sync exceeded the platform turn ceiling");
        return Response.json({ error: "The engine did not answer in time" }, { status: 504 });
      }
      // The child is gone; answering keeps a stopped run out of the error log.
      if (error instanceof NlpInvokeAbortedError) {
        return Response.json({ error: "The caller went away" }, { status: 408 });
      }
      throw error;
    }
  }

  /** The runner refuses before anything runs while it starts, so trying again is safe. */
  private async dispatchOnceStarted({
    projectId,
    event,
    signal,
  }: {
    projectId: string;
    event: ExecuteSyncRelayEvent;
    signal: AbortSignal;
  }) {
    const wait = this.options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const dispatch = () =>
      this.options.runtime.dispatch({
        projectId,
        body: event,
        origin: "scenario",
        signal,
        timeoutMs: this.options.turnCeilingMs,
      });
    const now = this.options.now ?? (() => nowInstant().epochMilliseconds);
    const deadline = now() + RUNNER_STARTING_PATIENCE_MS;
    while (now() + WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS <= deadline) {
      try {
        return await dispatch();
      } catch (error) {
        if (!isWorkflowRunnerStarting(error) || signal.aborted) throw error;
        logger.info({ projectId }, "the project's runner is still starting; the turn waits for it");
        await wait(WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS);
      }
    }

    return dispatch();
  }
}
