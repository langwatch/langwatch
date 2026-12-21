/**
 * Own decision model usage the ledger did not take: the call hands it over as a command, the
 * worker writes it through the outbox with backoff, and one that never lands ends dead.
 * Spec: modules/instant-eval-judge/specs/instant-eval-judge-own-model-spend.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type CommandEnvelope,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
  providerUsageRetryDelayMs,
} from "@langwatch/gateway-contract";

import type { InstantEvalJudgeModule } from "../app/instant-eval-judge.app.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import type { InstantEvalJudgeOwnModelUsageService } from "../services/instant-eval-judge-own-model-usage.service.ts";
import { RequestOwnModelUsageWriteCommand } from "./instant-eval-judge-own-model-spend.commands.ts";
import {
  INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PIPELINE_NAME,
  INSTANT_EVAL_JUDGE_OWN_MODEL_USAGE_AGGREGATE_TYPE,
  type OwnModelUsageWriteRequest,
  type OwnModelUsageWriteRequestedEvent,
  ownModelUsageWriteRequestedEventSchema,
  ownModelUsageWriteRequestSchema,
} from "./instant-eval-judge-own-model-spend.events.ts";
import {
  INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME,
  onOwnModelUsageWriteRequested,
  OWN_MODEL_SPEND_INITIAL_STATE,
  ownModelSpendStateSchema,
  WRITE_OWN_MODEL_USAGE_INTENT,
} from "./instant-eval-judge-own-model-spend.process.ts";

export type InstantEvalJudgeOwnModelSpendPipeline = StaticPipelineDefinition<
  OwnModelUsageWriteRequestedEvent,
  Record<string, Projection>,
  { name: "requestOwnModelUsageWrite"; payload: OwnModelUsageWriteRequest & CommandEnvelope }
>;

export function buildInstantEvalJudgeOwnModelSpendPipeline({
  ledger,
}: {
  ledger: Pick<InstantEvalJudgeOwnModelUsageService, "writeHandedOff">;
}): InstantEvalJudgeOwnModelSpendPipeline {
  return definePipeline({
    name: INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PIPELINE_NAME,
    aggregate: defineAggregate({ type: INSTANT_EVAL_JUDGE_OWN_MODEL_USAGE_AGGREGATE_TYPE }),
  })
    .withEvents([ownModelUsageWriteRequestedEventSchema])
    .withCommand("requestOwnModelUsageWrite", RequestOwnModelUsageWriteCommand)
    .withProcessManager(INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME, (pm) =>
      pm
        .state(ownModelSpendStateSchema, OWN_MODEL_SPEND_INITIAL_STATE)
        .intent(WRITE_OWN_MODEL_USAGE_INTENT, ownModelUsageWriteRequestSchema, ({ entry }) =>
          ledger.writeHandedOff({ entry }),
        )
        .on(ownModelUsageWriteRequestedEventSchema, onOwnModelUsageWriteRequested)
        .outbox({
          maxAttempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
          retryDelayMs: providerUsageRetryDelayMs,
          concurrency: 4,
        }),
    )
    .build();
}

export const instantEvalJudgeOwnModelSpendEventing = defineEventingModule({
  pipeline: INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PIPELINE_NAME,
  build: ({ app }: EventingSetup<InstantEvalJudgeRepositories, InstantEvalJudgeModule>) =>
    app.ownModelSpendPipeline(),
  connect: ({ app, commands }) => app.connectOwnModelSpendCommands(commands),
});
