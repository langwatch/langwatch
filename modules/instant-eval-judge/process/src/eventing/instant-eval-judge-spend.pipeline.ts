import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
/**
 * The judge's priced facts on the organization's aggregate (ADR-174 decisions 8, 13): one spend row
 * per request id, then its hold is released. The outbox resends a refused one (ADR-250, 10).
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import {
  PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
  providerUsageRetryDelayMs,
} from "@langwatch/gateway-contract";
import {
  INSTANT_EVAL_JUDGE_SPEND_AGGREGATE_TYPE,
  INSTANT_EVAL_JUDGE_SPEND_PIPELINE_NAME,
  INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE,
  type InstantEvalJudgeSpendPricedEventData,
  instantEvalJudgeSpendPricedEventDataSchema,
} from "@langwatch/instant-eval-judge-contract";

import type { InstantEvalJudgeModule } from "../app/instant-eval-judge.app.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import type { InstantEvalJudgeFactsService } from "../services/instant-eval-judge-facts.service.ts";
import type { InstantEvalJudgeService } from "../services/instant-eval-judge.service.ts";
import {
  type InstantEvalJudgeSpendPricedEvent,
  instantEvalJudgeSpendPricedEventSchema,
  RecordInstantEvalJudgeSpendPricedCommand,
} from "./instant-eval-judge-spend.commands.ts";
import {
  INSTANT_EVAL_JUDGE_SPEND_INITIAL_STATE,
  INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME,
  INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT,
  INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTERVAL_MS,
  instantEvalJudgeSpendPruneSchema,
  instantEvalJudgeSpendPruneWake,
  instantEvalJudgeSpendStateSchema,
  RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT,
} from "./instant-eval-judge-spend.process.ts";

export type InstantEvalJudgeSpendPipeline = StaticPipelineDefinition<
  InstantEvalJudgeSpendPricedEvent,
  Record<string, Projection>,
  { name: "recordSpendPriced"; payload: InstantEvalJudgeSpendPricedEventData }
>;

export function buildInstantEvalJudgeSpendPipeline({
  facts,
  judge,
  pruneRecorded,
}: {
  facts: Pick<InstantEvalJudgeFactsService, "recordSpend">;
  judge: Pick<InstantEvalJudgeService, "recordKeptSpend">;
  /** Deletes the outbox's recorded rows once they are old. */
  pruneRecorded: () => Promise<void>;
}): InstantEvalJudgeSpendPipeline {
  return definePipeline({
    name: INSTANT_EVAL_JUDGE_SPEND_PIPELINE_NAME,
    aggregate: defineAggregate({ type: INSTANT_EVAL_JUDGE_SPEND_AGGREGATE_TYPE }),
  })
    .withEvents([instantEvalJudgeSpendPricedEventSchema])
    .withCommand("recordSpendPriced", RecordInstantEvalJudgeSpendPricedCommand)
    .withProcessManager(INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME, (pm) =>
      pm
        .state(instantEvalJudgeSpendStateSchema, INSTANT_EVAL_JUDGE_SPEND_INITIAL_STATE)
        .intent(
          RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT,
          instantEvalJudgeSpendPricedEventDataSchema,
          (fact) => judge.recordKeptSpend({ fact }),
        )
        .intent(INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT, instantEvalJudgeSpendPruneSchema, () =>
          pruneRecorded(),
        )
        .schedule({ everyMs: INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTERVAL_MS })
        .onWake(instantEvalJudgeSpendPruneWake)
        .outbox({
          maxAttempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
          retryDelayMs: providerUsageRetryDelayMs,
          concurrency: 4,
        }),
    )
    .withEventSubscriber("instantEvalJudgeSpendRow", {
      events: [INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE],
      handler: async (event) => {
        // A paid model call never counts against the $1 free allowance (ADR-252 decision 5); it
        // skips admission, so it never holds the free budget either.
        if (event.data.billedAs === "model_call") return;
        const { organizationId, requestId, priceNanoUsd, occurredAt, holdId } = event.data;
        await facts.recordSpend({
          organizationId,
          requestId,
          spendNanoUsd: BigInt(priceNanoUsd),
          occurredAtMs: occurredAt,
          holdId,
        });
      },
    })
    .build();
}

export const instantEvalJudgeSpendEventing = defineEventingModule({
  pipeline: INSTANT_EVAL_JUDGE_SPEND_PIPELINE_NAME,
  build: ({
    app,
    processStore,
  }: EventingSetup<InstantEvalJudgeRepositories, InstantEvalJudgeModule>) => {
    app.connectSpendOutbox({ processStore });
    return app.spendPipeline();
  },
  connect: ({ app, commands }) => app.connectSpendCommands(commands),
});
