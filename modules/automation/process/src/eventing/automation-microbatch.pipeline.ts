/**
 * automation_microbatch: the one-minute clock and the per-project run of the triggers whose query
 * runs on the micro-batch (actions.md 6.4, ADR-246's shape). It records no events.
 * @see modules/automation/specs/trigger-query-microbatch.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { AutomationModule } from "../app/automation.app.ts";
import { TRIGGER_MICROBATCH_TICK_MS } from "../rules/automation-microbatch.rules.ts";
import { RunTriggerMicrobatchCommand } from "./automation-microbatch.commands.ts";
import {
  runTriggerMicrobatchPrune,
  runTriggerMicrobatchTick,
  type TriggerMicrobatchTickDeps,
} from "./automation-microbatch.intent.ts";
import {
  AUTOMATION_MICROBATCH_PIPELINE_NAME,
  AUTOMATION_MICROBATCH_PROCESS_NAME,
  TRIGGER_MICROBATCH_CLOCK_EVERY_MS,
  TRIGGER_MICROBATCH_CLOCK_INITIAL_STATE,
  triggerMicrobatchClockStateSchema,
  triggerMicrobatchClockWake,
  triggerMicrobatchTickSchema,
  type RunTriggerMicrobatchCommandData,
} from "./automation-microbatch.process.ts";

export type AutomationMicrobatchPipeline = StaticPipelineDefinition<
  never,
  Record<string, Projection>,
  { name: "runTriggerMicrobatch"; payload: RunTriggerMicrobatchCommandData }
>;

export type AutomationMicrobatchPipelineDeps = Readonly<{
  runCommand: RunTriggerMicrobatchCommand;
  tick: TriggerMicrobatchTickDeps;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
}>;

export function buildAutomationMicrobatchPipeline(
  deps: AutomationMicrobatchPipelineDeps,
): AutomationMicrobatchPipeline {
  return definePipeline({
    name: AUTOMATION_MICROBATCH_PIPELINE_NAME,
    // `global`, like the other clock pipelines: it appends no events.
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withCommandInstance({
      name: "runTriggerMicrobatch",
      handlerClass: RunTriggerMicrobatchCommand,
      instance: deps.runCommand,
      options: {
        serializeByAggregate: true,
        deduplication: {
          makeId: RunTriggerMicrobatchCommand.makeJobId.bind(RunTriggerMicrobatchCommand),
          ttlMs: 2 * TRIGGER_MICROBATCH_TICK_MS,
          // A resent tick after its run finished stays one run: a second would count ticks twice.
          shouldSurviveDispatch: true,
        },
      },
    })
    .withProcessManager(AUTOMATION_MICROBATCH_PROCESS_NAME, (pm) =>
      pm
        .state(triggerMicrobatchClockStateSchema, TRIGGER_MICROBATCH_CLOCK_INITIAL_STATE)
        // Both intents come before `onWake`, which emits both.
        .intent("tick", triggerMicrobatchTickSchema, runTriggerMicrobatchTick(deps.tick))
        .intent(
          "prune",
          triggerMicrobatchTickSchema,
          runTriggerMicrobatchPrune({ deleteDispatchedBefore: deps.deleteDispatchedBefore }),
        )
        .schedule({ everyMs: TRIGGER_MICROBATCH_CLOCK_EVERY_MS })
        .onWake(triggerMicrobatchClockWake)
        // The tick only sends commands; a rerun resends them and the project and tick absorb it.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 60 * 1000 }),
    )
    .build();
}

export const automationMicrobatchEventing = defineEventingModule({
  pipeline: AUTOMATION_MICROBATCH_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<never, AutomationModule>) =>
    app.microbatchPipeline({
      deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
    }),
  connect: ({ app, commands }) => app.connectMicrobatchCommands(commands),
});
