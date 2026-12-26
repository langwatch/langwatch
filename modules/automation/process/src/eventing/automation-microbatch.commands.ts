import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";

import type { AutomationMicrobatchRunService } from "../features/microbatch/services/automation-microbatch-run.service.ts";
import { triggerMicrobatchRunDedupId } from "../rules/automation-microbatch.rules.ts";
import {
  RUN_TRIGGER_MICROBATCH_COMMAND_TYPE,
  runTriggerMicrobatchCommandDataSchema,
  type RunTriggerMicrobatchCommandData,
} from "./automation-microbatch.process.ts";

/**
 * Runs one project's trigger micro-batch for one tick. It records no event: each match goes out
 * as a recordTriggerMatch command on `automations`. Serialized per project.
 */
export class RunTriggerMicrobatchCommand implements CommandHandler<
  Command<RunTriggerMicrobatchCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    RUN_TRIGGER_MICROBATCH_COMMAND_TYPE,
    runTriggerMicrobatchCommandDataSchema,
    "Run one project's trigger micro-batch for one tick",
  );

  static create(
    runner: Pick<AutomationMicrobatchRunService, "runProject">,
  ): RunTriggerMicrobatchCommand {
    return new RunTriggerMicrobatchCommand(runner);
  }

  private constructor(
    private readonly runner: Pick<AutomationMicrobatchRunService, "runProject">,
  ) {}

  static getAggregateId(payload: RunTriggerMicrobatchCommandData): string {
    return payload.tenantId;
  }

  static getSpanAttributes(
    payload: RunTriggerMicrobatchCommandData,
  ): Record<string, string | number> {
    return { "payload.tenant.id": payload.tenantId, "payload.tick.at": payload.occurredAt };
  }

  static makeJobId(payload: RunTriggerMicrobatchCommandData): string {
    return triggerMicrobatchRunDedupId(payload);
  }

  async handle(command: Command<RunTriggerMicrobatchCommandData>): Promise<never[]> {
    const { tenantId, occurredAt } = command.data;
    await this.runner.runProject({ projectId: tenantId, tickAt: occurredAt });
    return [];
  }
}
