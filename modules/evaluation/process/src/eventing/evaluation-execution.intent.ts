import {
  type EvaluationProcessingEvent,
  EXECUTE_EVALUATION_COMMAND_TYPE,
  executeEvaluationCommandDataSchema,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";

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

  static getAggregateId(payload: ExecuteEvaluationCommandData): string {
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
    if (payload.threadIdleTimeout && payload.threadIdleTimeout > 0 && payload.threadId) {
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
