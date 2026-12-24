/**
 * Langevals provider usage the ledger did not take: the call hands it over as a command, the
 * worker writes it through the outbox with backoff, and one that never lands ends dead.
 * Spec: modules/evaluation/specs/evaluation-provider-spend.feature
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

import type { EvaluationModule } from "../app/evaluation.app.ts";
import type { LangevalsProviderSpendService } from "../features/evaluators/services/langevals-provider-spend.service.ts";
import { RequestEvaluationUsageWriteCommand } from "./evaluation-provider-spend.commands.ts";
import {
  EVALUATION_PROVIDER_SPEND_PIPELINE_NAME,
  EVALUATION_PROVIDER_USAGE_AGGREGATE_TYPE,
  type EvaluationUsageWriteRequest,
  type EvaluationUsageWriteRequestedEvent,
  evaluationUsageWriteRequestedEventSchema,
  evaluationUsageWriteRequestSchema,
} from "./evaluation-provider-spend.events.ts";
import {
  EVALUATION_PROVIDER_SPEND_PROCESS_NAME,
  EVALUATION_SPEND_INITIAL_STATE,
  evaluationSpendStateSchema,
  onEvaluationUsageWriteRequested,
  WRITE_EVALUATION_USAGE_INTENT,
} from "./evaluation-provider-spend.process.ts";

export type EvaluationProviderSpendPipeline = StaticPipelineDefinition<
  EvaluationUsageWriteRequestedEvent,
  Record<string, Projection>,
  { name: "requestEvaluationUsageWrite"; payload: EvaluationUsageWriteRequest & CommandEnvelope }
>;

export function buildEvaluationProviderSpendPipeline({
  ledger,
}: {
  ledger: Pick<LangevalsProviderSpendService, "writeHandedOff">;
}): EvaluationProviderSpendPipeline {
  return definePipeline({
    name: EVALUATION_PROVIDER_SPEND_PIPELINE_NAME,
    aggregate: defineAggregate({ type: EVALUATION_PROVIDER_USAGE_AGGREGATE_TYPE }),
  })
    .withEvents([evaluationUsageWriteRequestedEventSchema])
    .withCommand("requestEvaluationUsageWrite", RequestEvaluationUsageWriteCommand)
    .withProcessManager(EVALUATION_PROVIDER_SPEND_PROCESS_NAME, (pm) =>
      pm
        .state(evaluationSpendStateSchema, EVALUATION_SPEND_INITIAL_STATE)
        .intent(WRITE_EVALUATION_USAGE_INTENT, evaluationUsageWriteRequestSchema, ({ entry }) =>
          ledger.writeHandedOff({ entry }),
        )
        .on(evaluationUsageWriteRequestedEventSchema, onEvaluationUsageWriteRequested)
        .outbox({
          maxAttempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
          retryDelayMs: providerUsageRetryDelayMs,
          concurrency: 4,
        }),
    )
    .build();
}

export const evaluationProviderSpendEventing = defineEventingModule({
  pipeline: EVALUATION_PROVIDER_SPEND_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, EvaluationModule>) => app.providerSpendPipeline(),
  connect: ({ app, commands }) => app.connectProviderSpendCommands(commands),
});
