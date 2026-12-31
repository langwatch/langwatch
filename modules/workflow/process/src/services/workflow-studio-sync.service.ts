import { createLogger, type Logger } from "@langwatch/observability";
import {
  workflowEngineAnswerSchema,
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
  type StudioClientEvent,
  type WorkflowRunAnswer,
  type WorkflowRunOrigin,
} from "@langwatch/workflow-contract";

import type { WorkflowNlpRuntime } from "../app/workflow.app.ts";
import {
  InvokePayloadTooLargeError,
  NlpInvokeTimeoutError,
} from "../channels/workflow-nlp-lambda.channel.ts";
import { isInvokeThrottled } from "../rules/nlp-lambda-invoke-retry.rules.ts";
import { STUDIO_SYNC_TIMEOUT_DEFAULT_MS } from "../rules/studio-sync.rules.ts";
import { WorkflowNlpExecutionService } from "./workflow-nlp-execution.service.ts";

const defaultLogger = createLogger("langwatch:workflows:studio-sync");

type StudioSyncOptions = { runtime: WorkflowNlpRuntime; logger: Pick<Logger, "error"> };

const TOO_MANY_REQUESTS = 429;
const PAYLOAD_TOO_LARGE = 413;

/** An invoke refused before the engine ran, as the status an engine over HTTP would answer. */
function refusedInvokeOf(error: unknown): unknown {
  if (error instanceof InvokePayloadTooLargeError) {
    const { bytes, limit: limitBytes, name: errorType } = error;
    return new WorkflowExecutionFailedError({
      reasons: [error],
      meta: { upstreamStatus: PAYLOAD_TOO_LARGE, errorType, bytes, limitBytes },
    });
  }
  if (!(error instanceof Error) || !isInvokeThrottled(error)) return error;
  return new WorkflowExecutionFailedError({
    reasons: [error],
    meta: { upstreamStatus: TOO_MANY_REQUESTS, errorType: error.name },
  });
}

/** A peer's prepared Studio event run to completion on its project's own engine. */
export class WorkflowStudioSyncService {
  static create(options: {
    runtime: WorkflowNlpRuntime;
    logger?: Pick<Logger, "error">;
  }): WorkflowStudioSyncService {
    return new WorkflowStudioSyncService({ logger: defaultLogger, ...options });
  }

  private constructor(private readonly options: StudioSyncOptions) {}

  async execute(input: {
    projectId: string;
    event: StudioClientEvent;
    origin: WorkflowRunOrigin;
    causalityDepth?: number;
    parentTrace?: { traceId: string; parentSpanId: string };
    /** Absent, the engine call gets the default deadline: never an unbounded wait. */
    timeoutMs?: number;
    isBackground?: boolean;
    signal?: AbortSignal;
  }): Promise<WorkflowRunAnswer> {
    const { logger } = this.options;
    const timeoutMs = input.timeoutMs ?? STUDIO_SYNC_TIMEOUT_DEFAULT_MS;
    // The deadline can fire while the headers are awaited or while the body is still read; a
    // dependency's own TimeoutError before the budget is spent stays that dependency's failure.
    const budget = AbortSignal.timeout(timeoutMs);
    const endIfTimedOut = (error: unknown): never => {
      const pastDeadline =
        error instanceof NlpInvokeTimeoutError ||
        (error instanceof Error &&
          error.name === "TimeoutError" &&
          budget.aborted &&
          !input.signal?.aborted);
      if (!pastDeadline) throw refusedInvokeOf(error);
      logger.error(
        { projectId: input.projectId, origin: input.origin, timeoutMs },
        "nlpgo execute_sync did not answer in time",
      );
      throw new WorkflowExecutionTimedOutError({ timeoutMs, reasons: [error] });
    };
    const response = await this.options.runtime
      .dispatch({
        projectId: input.projectId,
        body: input.event,
        origin: input.origin,
        ...(input.causalityDepth === undefined ? {} : { causalityDepth: input.causalityDepth }),
        ...(input.parentTrace ? { parentTrace: input.parentTrace } : {}),
        timeoutMs,
        ...(input.isBackground ? { isBackground: true } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      })
      .catch(endIfTimedOut);
    if (!response.ok) {
      const failure = await WorkflowNlpExecutionService.engineFailureOf(response);
      logger.error(
        {
          upstreamStatus: response.status,
          statusText: response.statusText,
          ...failure,
          projectId: input.projectId,
          origin: input.origin,
        },
        "nlpgo execute_sync returned a non-OK response",
      );

      throw new WorkflowExecutionFailedError({
        meta: {
          upstreamStatus: response.status,
          ...(failure.errorType === undefined ? {} : { errorType: failure.errorType }),
        },
      });
    }

    return workflowEngineAnswerSchema.parse(await response.json().catch(endIfTimedOut));
  }
}
