import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { EvaluationDailyCheckService } from "../features/review/services/evaluation-daily-check.service.ts";
import {
  RUN_ONLINE_EVALUATION_DAILY_CHECKS_COMMAND_TYPE,
  runOnlineEvaluationDailyChecksCommandDataSchema,
  type RunOnlineEvaluationDailyChecksCommandData,
} from "./evaluation-daily-check.process.ts";

/** Runs one online evaluation's checks of the day. It records no event. ADR-283. */
export class RunOnlineEvaluationDailyChecksCommand implements CommandHandler<
  Command<RunOnlineEvaluationDailyChecksCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    RUN_ONLINE_EVALUATION_DAILY_CHECKS_COMMAND_TYPE,
    runOnlineEvaluationDailyChecksCommandDataSchema,
    "Run an online evaluation's checks of the day",
  );

  static create(
    checks: Pick<EvaluationDailyCheckService, "run">,
  ): RunOnlineEvaluationDailyChecksCommand {
    return new RunOnlineEvaluationDailyChecksCommand(checks);
  }

  private constructor(private readonly checks: Pick<EvaluationDailyCheckService, "run">) {}

  static getAggregateId(payload: RunOnlineEvaluationDailyChecksCommandData): string {
    return payload.monitorId;
  }

  static getSpanAttributes(
    payload: RunOnlineEvaluationDailyChecksCommandData,
  ): Record<string, string | number> {
    return {
      "payload.tenant.id": payload.tenantId,
      "payload.monitor.id": payload.monitorId,
      "payload.day": payload.day,
    };
  }

  static makeJobId(payload: RunOnlineEvaluationDailyChecksCommandData): string {
    return `daily-check:${payload.tenantId}:${payload.monitorId}:${payload.tickAt}`;
  }

  async handle(command: Command<RunOnlineEvaluationDailyChecksCommandData>): Promise<never[]> {
    const { tenantId: projectId, monitorId, day } = command.data;
    await this.checks.run({ projectId, monitorId, day });
    return [];
  }
}
