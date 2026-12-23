import {
  type EvaluationProcessingEvent,
  EXECUTE_EVALUATION_COMMAND_TYPE,
  executeEvaluationCommandDataSchema,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { backfillLaneOf } from "../rules/evaluation-backfill.rules.ts";

const schema = defineCommandSchema(
  EXECUTE_EVALUATION_COMMAND_TYPE,
  executeEvaluationCommandDataSchema,
  "Command to execute a single evaluation",
);

/** Retry-safe command boundary for Evaluation execution effects. */
export class ExecuteEvaluationCommand implements CommandHandler<
  Command<ExecuteEvaluationCommandData>,
  EvaluationProcessingEvent
> {
  static readonly schema = schema;

  static create(
    intent: Pick<EvaluationExecutionIntentService, "execute">,
  ): ExecuteEvaluationCommand {
    return new ExecuteEvaluationCommand(intent);
  }

  private constructor(private readonly intent: Pick<EvaluationExecutionIntentService, "execute">) {}

  /**
   * A thread-level command waiting out its idle window shares one group per thread and evaluator:
   * the dedup only finds and pushes back a waiting job in the sender's own group, so the thread
   * runs once. A backfill's traces share a few groups, so few are judged at once (ADR-277).
   */
  static getAggregateId(payload: ExecuteEvaluationCommandData): string {
    // A retry waits out its delay in a group of its own, so the lane goes on without it.
    if (payload.backfill && (payload.attempt ?? 1) === 1) {
      return backfillLaneOf({ backfillId: payload.backfill.id, traceId: payload.traceId });
    }
    if (waitsOutThreadIdle(payload)) {
      return `thread:${payload.threadId}:${payload.evaluatorId}`;
    }
    return payload.evaluationId;
  }

  static getSpanAttributes(
    payload: ExecuteEvaluationCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.evaluation.id": payload.evaluationId,
      "payload.evaluator.id": payload.evaluatorId,
      "payload.evaluator.type": payload.evaluatorType,
      "payload.trace.id": payload.traceId,
    };
  }

  /**
   * A conversation's quiet end waits on each trace of its own: one job per thread would keep the
   * first trace, since each job sits in its own evaluation's group. ADR-260.
   */
  static makeJobId(payload: ExecuteEvaluationCommandData): string {
    if (payload.conversation?.stage === "ended" && !payload.microbatch) {
      return `exec:${payload.tenantId}:end:${payload.traceId}:${payload.evaluatorId}`;
    }
    if (debouncesByThread(payload)) {
      return `exec:${payload.tenantId}:thread:${payload.threadId}:${payload.evaluatorId}`;
    }
    return `exec:${payload.tenantId}:${payload.traceId}:${payload.evaluatorId}`;
  }

  /** One job per retried attempt, so a retry never collapses onto the first send or another. */
  static makeRetryJobId(payload: ExecuteEvaluationCommandData): string {
    return `exec:${payload.tenantId}:${payload.evaluationId}:attempt:${payload.attempt ?? 1}`;
  }

  handle(command: Command<ExecuteEvaluationCommandData>): Promise<EvaluationProcessingEvent[]> {
    return this.intent.execute(command.data);
  }
}

/** A thread-level command with an idle window: one dedup id per thread and evaluator. */
function debouncesByThread(payload: ExecuteEvaluationCommandData): boolean {
  return !!payload.threadId && (payload.threadIdleTimeout ?? 0) > 0;
}

/** The first send of a thread-level command, delayed by its idle window; not a retry or a check. */
function waitsOutThreadIdle(payload: ExecuteEvaluationCommandData): boolean {
  return (
    debouncesByThread(payload) &&
    !payload.conversation &&
    !payload.microbatch &&
    (payload.attempt ?? 1) === 1
  );
}
