/**
 * evaluation_batch: the one-minute clock and the per-evaluation run of batch-level online
 * evaluations (ADR-261), a backfill's (ADR-277), the daily checks' (ADR-283) and the stuck-run
 * sweep's clock. It records no events.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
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
import { BATCH_TICK_MS } from "../rules/evaluation-batch.rules.ts";
import { DAILY_CHECK_TICK_MS } from "../rules/evaluation-daily-check.rules.ts";
import { STUCK_RUN_SWEEP_EVERY_MS } from "../rules/evaluation-stuck-run.rules.ts";
import { RunOnlineEvaluationBackfillCommand } from "./evaluation-backfill.commands.ts";
import { runBackfillTick, type BackfillTickDeps } from "./evaluation-backfill.intent.ts";
import {
  BACKFILL_CLOCK_INITIAL_STATE,
  EVALUATION_BACKFILL_PROCESS_NAME,
  backfillClockStateSchema,
  backfillClockWake,
  backfillTickSchema,
  type RunOnlineEvaluationBackfillCommandData,
} from "./evaluation-backfill.process.ts";
import { RunOnlineEvaluationBatchCommand } from "./evaluation-batch.commands.ts";
import { runBatchPrune, runBatchTick, type BatchTickDeps } from "./evaluation-batch.intent.ts";
import {
  BATCH_CLOCK_EVERY_MS,
  BATCH_CLOCK_INITIAL_STATE,
  EVALUATION_BATCH_PIPELINE_NAME,
  EVALUATION_BATCH_PROCESS_NAME,
  batchClockStateSchema,
  batchClockWake,
  batchTickSchema,
  type RunOnlineEvaluationBatchCommandData,
} from "./evaluation-batch.process.ts";
import { RunOnlineEvaluationDailyChecksCommand } from "./evaluation-daily-check.commands.ts";
import { runDailyCheckTick, type DailyCheckTickDeps } from "./evaluation-daily-check.intent.ts";
import {
  DAILY_CHECK_CLOCK_INITIAL_STATE,
  EVALUATION_DAILY_CHECK_PROCESS_NAME,
  dailyCheckClockStateSchema,
  dailyCheckClockWake,
  dailyCheckTickSchema,
  type RunOnlineEvaluationDailyChecksCommandData,
} from "./evaluation-daily-check.process.ts";
import {
  EVALUATION_STUCK_RUN_PROCESS_NAME,
  STUCK_RUN_SWEEP_INITIAL_STATE,
  stuckRunSweepSchema,
  stuckRunSweepStateSchema,
  stuckRunSweepWake,
} from "./evaluation-stuck-run.process.ts";

export type EvaluationBatchPipeline = StaticPipelineDefinition<
  never,
  Record<string, Projection>,
  | { name: "runOnlineEvaluationBatch"; payload: RunOnlineEvaluationBatchCommandData }
  | { name: "runOnlineEvaluationBackfill"; payload: RunOnlineEvaluationBackfillCommandData }
  | { name: "runOnlineEvaluationDailyChecks"; payload: RunOnlineEvaluationDailyChecksCommandData }
>;

type EvaluationBatchPipelineDeps = Readonly<{
  runCommand: RunOnlineEvaluationBatchCommand;
  tick: BatchTickDeps;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  backfills: Readonly<{
    runCommand: RunOnlineEvaluationBackfillCommand;
    tick: BackfillTickDeps;
  }>;
  dailyChecks: Readonly<{
    runCommand: RunOnlineEvaluationDailyChecksCommand;
    tick: DailyCheckTickDeps;
  }>;
  /** Ends the runs that stopped making progress (evaluation-stuck-run-sweep.feature). */
  sweepStuckRuns: (input: { nowMs: number }) => Promise<unknown>;
}>;

export function buildEvaluationBatchPipeline(
  deps: EvaluationBatchPipelineDeps,
): EvaluationBatchPipeline {
  return definePipeline({
    name: EVALUATION_BATCH_PIPELINE_NAME,
    // `global`, like the other clock pipelines: it appends no events.
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withCommandInstance({
      name: "runOnlineEvaluationBatch",
      handlerClass: RunOnlineEvaluationBatchCommand,
      instance: deps.runCommand,
      options: {
        serializeByAggregate: true,
        deduplication: {
          makeId: RunOnlineEvaluationBatchCommand.makeJobId.bind(RunOnlineEvaluationBatchCommand),
          ttlMs: 2 * BATCH_TICK_MS,
          shouldSurviveDispatch: true,
        },
      },
    })
    .withCommandInstance({
      name: "runOnlineEvaluationBackfill",
      handlerClass: RunOnlineEvaluationBackfillCommand,
      instance: deps.backfills.runCommand,
      options: {
        serializeByAggregate: true,
        deduplication: {
          makeId: RunOnlineEvaluationBackfillCommand.makeJobId.bind(
            RunOnlineEvaluationBackfillCommand,
          ),
          ttlMs: 2 * BATCH_TICK_MS,
          shouldSurviveDispatch: true,
        },
      },
    })
    .withCommandInstance({
      name: "runOnlineEvaluationDailyChecks",
      handlerClass: RunOnlineEvaluationDailyChecksCommand,
      instance: deps.dailyChecks.runCommand,
      options: {
        // A run calls a model up to 20 times, so new traces keep a part of the project's slots.
        // Not `serializeByAggregate`: its group is shared, so every clock's runs would be limited.
        limitedSlots: true,
        deduplication: {
          makeId: RunOnlineEvaluationDailyChecksCommand.makeJobId.bind(
            RunOnlineEvaluationDailyChecksCommand,
          ),
          ttlMs: 2 * DAILY_CHECK_TICK_MS,
          shouldSurviveDispatch: true,
        },
      },
    })
    .withProcessManager(EVALUATION_BATCH_PROCESS_NAME, (pm) =>
      pm
        .state(batchClockStateSchema, BATCH_CLOCK_INITIAL_STATE)
        // Both intents come before `onWake`, which emits both.
        .intent("tick", batchTickSchema, runBatchTick(deps.tick))
        .intent(
          "prune",
          batchTickSchema,
          runBatchPrune({ deleteDispatchedBefore: deps.deleteDispatchedBefore }),
        )
        .schedule({ everyMs: BATCH_CLOCK_EVERY_MS })
        .onWake(batchClockWake)
        // The tick only sends commands; a rerun resends them and their dedup absorbs it.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 60 * 1000 }),
    )
    .withProcessManager(EVALUATION_BACKFILL_PROCESS_NAME, (pm) =>
      pm
        .state(backfillClockStateSchema, BACKFILL_CLOCK_INITIAL_STATE)
        .intent("tick", backfillTickSchema, runBackfillTick(deps.backfills.tick))
        .schedule({ everyMs: BATCH_TICK_MS })
        .onWake(backfillClockWake)
        // The tick only sends commands; a rerun resends them and their dedup absorbs it.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 60 * 1000 }),
    )
    .withProcessManager(EVALUATION_DAILY_CHECK_PROCESS_NAME, (pm) =>
      pm
        .state(dailyCheckClockStateSchema, DAILY_CHECK_CLOCK_INITIAL_STATE)
        .intent("tick", dailyCheckTickSchema, runDailyCheckTick(deps.dailyChecks.tick))
        .schedule({ everyMs: DAILY_CHECK_TICK_MS })
        .onWake(dailyCheckClockWake)
        // It reads every project's evaluations before it sends, so it holds the row for longer.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 15 * 60 * 1000 }),
    )
    .withProcessManager(EVALUATION_STUCK_RUN_PROCESS_NAME, (pm) =>
      pm
        .state(stuckRunSweepStateSchema, STUCK_RUN_SWEEP_INITIAL_STATE)
        .intent("sweep", stuckRunSweepSchema, async ({ scheduledFor }) => {
          await deps.sweepStuckRuns({ nowMs: scheduledFor });
        })
        .schedule({ everyMs: STUCK_RUN_SWEEP_EVERY_MS })
        .onWake(stuckRunSweepWake)
        // One sweep at a time; a rerun resends completions their keys absorb.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 15 * 60 * 1000 }),
    )
    .build();
}

export const evaluationBatchEventing = defineEventingModule({
  pipeline: EVALUATION_BATCH_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<never, EvaluationModule>) =>
    app.batchPipeline({
      deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
    }),
  connect: ({ app, commands }) => app.connectBatchCommands(commands),
});
