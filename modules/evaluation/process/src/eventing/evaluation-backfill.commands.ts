import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { EvaluationBackfillRunService } from "../features/backfill/services/evaluation-backfill-run.service.ts";
import {
  RUN_ONLINE_EVALUATION_BACKFILL_COMMAND_TYPE,
  runOnlineEvaluationBackfillCommandDataSchema,
  type RunOnlineEvaluationBackfillCommandData,
} from "./evaluation-backfill.process.ts";

/**
 * Runs one backfill's next minute. It records no event: each trace goes out as an
 * executeEvaluation command. Serialized per backfill. ADR-277.
 */
export class RunOnlineEvaluationBackfillCommand implements CommandHandler<
  Command<RunOnlineEvaluationBackfillCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    RUN_ONLINE_EVALUATION_BACKFILL_COMMAND_TYPE,
    runOnlineEvaluationBackfillCommandDataSchema,
    "Run an online evaluation's backfill for a minute",
  );

  static create(
    runner: Pick<EvaluationBackfillRunService, "run">,
  ): RunOnlineEvaluationBackfillCommand {
    return new RunOnlineEvaluationBackfillCommand(runner);
  }

  private constructor(private readonly runner: Pick<EvaluationBackfillRunService, "run">) {}

  static getAggregateId(payload: RunOnlineEvaluationBackfillCommandData): string {
    return payload.backfillId;
  }

  static getSpanAttributes(
    payload: RunOnlineEvaluationBackfillCommandData,
  ): Record<string, string | number> {
    return {
      "payload.tenant.id": payload.tenantId,
      "payload.backfill.id": payload.backfillId,
    };
  }

  static makeJobId(payload: RunOnlineEvaluationBackfillCommandData): string {
    return `backfill:${payload.tenantId}:${payload.backfillId}:${payload.tickAt}`;
  }

  async handle(command: Command<RunOnlineEvaluationBackfillCommandData>): Promise<never[]> {
    const { tenantId: projectId, backfillId: id } = command.data;
    await this.runner.run({ projectId, id });
    return [];
  }
}
