import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { AccountSuspensionModule } from "../app/account-suspension.app.ts";
import type { AccountSuspensionRepositories } from "../repositories/account-suspension.repositories.ts";
import {
  ACCOUNT_SUSPENSION_SWEEP_INTERVAL_MS,
  ACCOUNT_SUSPENSION_SWEEP_PROCESS_NAME,
  ACCOUNT_SUSPENSION_SWEEP_ROW_RETENTION_MS,
  accountSuspensionSweepSchema,
  accountSuspensionSweepStateSchema,
  accountSuspensionSweepWake,
} from "./account-suspension-sweep.process.ts";

export const ACCOUNT_SUSPENSION_SWEEP_PIPELINE_NAME = "account_suspension_sweep";

/** Reruns each suspension a run left part way, then marks it failed and alerts (ADR-209). */
export function buildAccountSuspensionSweep({
  app,
  processStore,
}: EventingSetup<
  unknown,
  Pick<AccountSuspensionModule, "retryStuckSuspensions">
>): StaticPipelineDefinition<never> {
  return definePipeline({
    name: ACCOUNT_SUSPENSION_SWEEP_PIPELINE_NAME,
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withProcessManager(ACCOUNT_SUSPENSION_SWEEP_PROCESS_NAME, (pm) =>
      pm
        .state(accountSuspensionSweepStateSchema, { lastSweepAt: null })
        .schedule({ everyMs: ACCOUNT_SUSPENSION_SWEEP_INTERVAL_MS })
        .onWake(accountSuspensionSweepWake)
        .intent("sweep", accountSuspensionSweepSchema, async () => {
          const startedAt = nowInstant().epochMilliseconds;
          await app.retryStuckSuspensions();
          await processStore
            .deleteDispatchedBefore({
              processName: ACCOUNT_SUSPENSION_SWEEP_PROCESS_NAME,
              before: startedAt - ACCOUNT_SUSPENSION_SWEEP_ROW_RETENTION_MS,
            })
            .catch(() => 0);
        })
        // Each rerun is claimed per row, so a retried sweep never runs one twice at once.
        .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3, concurrency: 1, batchSize: 1 }),
    )
    .build();
}

export const accountSuspensionSweepEventing = defineEventingModule({
  pipeline: ACCOUNT_SUSPENSION_SWEEP_PIPELINE_NAME,
  build: (setup: EventingSetup<AccountSuspensionRepositories, AccountSuspensionModule>) =>
    buildAccountSuspensionSweep(setup),
});
