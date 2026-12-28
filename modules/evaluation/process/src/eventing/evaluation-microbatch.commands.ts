import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { EvaluationMicrobatchRunService } from "../features/microbatch/services/evaluation-microbatch-run.service.ts";
import { microbatchRunDedupId } from "../rules/evaluation-microbatch.rules.ts";
import {
  RUN_ONLINE_EVALUATION_MICROBATCH_COMMAND_TYPE,
  runOnlineEvaluationMicrobatchCommandDataSchema,
  type RunOnlineEvaluationMicrobatchCommandData,
} from "./evaluation-microbatch.process.ts";

/**
 * Runs one project's micro-batch for one tick. It records no event: what it judges goes out as
 * executeEvaluation commands, each recording its own result. Serialized per project. ADR-246.
 */
export class RunOnlineEvaluationMicrobatchCommand implements CommandHandler<
  Command<RunOnlineEvaluationMicrobatchCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    RUN_ONLINE_EVALUATION_MICROBATCH_COMMAND_TYPE,
    runOnlineEvaluationMicrobatchCommandDataSchema,
    "Run one project's online evaluation micro-batch for one tick",
  );

  static create(
    runner: Pick<EvaluationMicrobatchRunService, "runProject">,
  ): RunOnlineEvaluationMicrobatchCommand {
    return new RunOnlineEvaluationMicrobatchCommand(runner);
  }

  private constructor(
    private readonly runner: Pick<EvaluationMicrobatchRunService, "runProject">,
  ) {}

  static getAggregateId(payload: RunOnlineEvaluationMicrobatchCommandData): string {
    return payload.tenantId;
  }

  static getSpanAttributes(
    payload: RunOnlineEvaluationMicrobatchCommandData,
  ): Record<string, string | number> {
    return { "payload.tenant.id": payload.tenantId, "payload.tick.at": payload.occurredAt };
  }

  static makeJobId(payload: RunOnlineEvaluationMicrobatchCommandData): string {
    return microbatchRunDedupId(payload);
  }

  async handle(command: Command<RunOnlineEvaluationMicrobatchCommandData>): Promise<never[]> {
    const { tenantId, occurredAt } = command.data;
    await this.runner.runProject({ projectId: tenantId, tickAt: occurredAt });
    return [];
  }
}
