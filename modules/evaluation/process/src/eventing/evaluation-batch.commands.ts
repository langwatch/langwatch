import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { EvaluationBatchRunService } from "../features/batch/services/evaluation-batch-run.service.ts";
import { batchRunDedupId } from "../rules/evaluation-batch.rules.ts";
import {
  RUN_ONLINE_EVALUATION_BATCH_COMMAND_TYPE,
  runOnlineEvaluationBatchCommandDataSchema,
  type RunOnlineEvaluationBatchCommandData,
} from "./evaluation-batch.process.ts";

/**
 * Runs one batch evaluation's due windows, oldest first. It records no event: each item goes out
 * as an executeEvaluation command. Serialized per evaluation. ADR-261.
 */
export class RunOnlineEvaluationBatchCommand implements CommandHandler<
  Command<RunOnlineEvaluationBatchCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    RUN_ONLINE_EVALUATION_BATCH_COMMAND_TYPE,
    runOnlineEvaluationBatchCommandDataSchema,
    "Run one batch-level online evaluation's due windows",
  );

  static create(
    runner: Pick<EvaluationBatchRunService, "runMonitor">,
  ): RunOnlineEvaluationBatchCommand {
    return new RunOnlineEvaluationBatchCommand(runner);
  }

  private constructor(private readonly runner: Pick<EvaluationBatchRunService, "runMonitor">) {}

  static getAggregateId(payload: RunOnlineEvaluationBatchCommandData): string {
    return payload.monitorId;
  }

  static getSpanAttributes(
    payload: RunOnlineEvaluationBatchCommandData,
  ): Record<string, string | number> {
    return {
      "payload.tenant.id": payload.tenantId,
      "payload.monitor.id": payload.monitorId,
      "payload.due_end": payload.dueEndMs,
    };
  }

  static makeJobId(payload: RunOnlineEvaluationBatchCommandData): string {
    return batchRunDedupId(payload);
  }

  async handle(command: Command<RunOnlineEvaluationBatchCommandData>): Promise<never[]> {
    await this.runner.runMonitor({
      projectId: command.data.tenantId,
      monitorId: command.data.monitorId,
    });
    return [];
  }
}
