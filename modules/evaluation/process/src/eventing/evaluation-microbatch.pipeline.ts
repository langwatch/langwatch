/**
 * evaluation_microbatch: the one-minute clock and the per-project run of the online evaluations
 * whose query runs on the micro-batch (ADR-246). It records no events.
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { EvaluationModule } from "../app/evaluation.app.ts";
import { MICROBATCH_TICK_MS } from "../rules/evaluation-microbatch.rules.ts";
import { RunOnlineEvaluationMicrobatchCommand } from "./evaluation-microbatch.commands.ts";
import {
  runMicrobatchPrune,
  runMicrobatchTick,
  type MicrobatchTickDeps,
} from "./evaluation-microbatch.intent.ts";
import {
  EVALUATION_MICROBATCH_PIPELINE_NAME,
  EVALUATION_MICROBATCH_PROCESS_NAME,
  MICROBATCH_CLOCK_EVERY_MS,
  MICROBATCH_CLOCK_INITIAL_STATE,
  microbatchClockStateSchema,
  microbatchClockWake,
  microbatchTickSchema,
  type RunOnlineEvaluationMicrobatchCommandData,
} from "./evaluation-microbatch.process.ts";

export type EvaluationMicrobatchPipeline = StaticPipelineDefinition<
  never,
  Record<string, Projection>,
  { name: "runOnlineEvaluationMicrobatch"; payload: RunOnlineEvaluationMicrobatchCommandData }
>;

export type EvaluationMicrobatchPipelineDeps = Readonly<{
  runCommand: RunOnlineEvaluationMicrobatchCommand;
  tick: MicrobatchTickDeps;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
}>;

export function buildEvaluationMicrobatchPipeline(
  deps: EvaluationMicrobatchPipelineDeps,
): EvaluationMicrobatchPipeline {
  return definePipeline({
    name: EVALUATION_MICROBATCH_PIPELINE_NAME,
    // `global`, like the other clock pipelines: it appends no events.
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withCommandInstance({
      name: "runOnlineEvaluationMicrobatch",
      handlerClass: RunOnlineEvaluationMicrobatchCommand,
      instance: deps.runCommand,
      options: {
        serializeByAggregate: true,
        deduplication: {
          makeId: RunOnlineEvaluationMicrobatchCommand.makeJobId.bind(
            RunOnlineEvaluationMicrobatchCommand,
          ),
          ttlMs: 2 * MICROBATCH_TICK_MS,
          // A resent tick after its run finished stays one run: a second would count ticks twice.
          shouldSurviveDispatch: true,
        },
      },
    })
    .withProcessManager(EVALUATION_MICROBATCH_PROCESS_NAME, (pm) =>
      pm
        .state(microbatchClockStateSchema, MICROBATCH_CLOCK_INITIAL_STATE)
        // Both intents come before `onWake`, which emits both.
        .intent("tick", microbatchTickSchema, runMicrobatchTick(deps.tick))
        .intent(
          "prune",
          microbatchTickSchema,
          runMicrobatchPrune({ deleteDispatchedBefore: deps.deleteDispatchedBefore }),
        )
        .schedule({ everyMs: MICROBATCH_CLOCK_EVERY_MS })
        .onWake(microbatchClockWake)
        // The tick only sends commands; a rerun resends them and the project and tick absorb it.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 60 * 1000 }),
    )
    .build();
}

export const evaluationMicrobatchEventing = defineEventingModule({
  pipeline: EVALUATION_MICROBATCH_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<never, EvaluationModule>) =>
    app.microbatchPipeline({
      deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
    }),
  connect: ({ app, commands }) => app.connectMicrobatchCommands(commands),
});
