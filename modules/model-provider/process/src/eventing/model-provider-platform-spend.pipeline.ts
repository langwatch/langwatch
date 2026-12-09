/**
 * Platform call usage the ledger did not take: the call hands it over as a command, the worker
 * writes it through the outbox with backoff, and one that never lands ends dead.
 * Spec: modules/model-provider/specs/model-provider-platform-spend.feature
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

import type { ModelProviderModule } from "../app/model-provider.app.ts";
import type { ModelProviderRepositories } from "../repositories/model-provider.repositories.ts";
import type { ModelProviderUsageMeteringService } from "../services/model-provider-usage-metering.service.ts";
import { RequestPlatformUsageWriteCommand } from "./model-provider-platform-spend.commands.ts";
import {
  MODEL_PROVIDER_PLATFORM_SPEND_PIPELINE_NAME,
  MODEL_PROVIDER_PLATFORM_USAGE_AGGREGATE_TYPE,
  type PlatformUsageWriteRequest,
  type PlatformUsageWriteRequestedEvent,
  platformUsageWriteRequestedEventSchema,
  platformUsageWriteRequestSchema,
} from "./model-provider-platform-spend.events.ts";
import {
  MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME,
  onPlatformUsageWriteRequested,
  PLATFORM_SPEND_INITIAL_STATE,
  platformSpendStateSchema,
  WRITE_PLATFORM_USAGE_INTENT,
} from "./model-provider-platform-spend.process.ts";

export type ModelProviderPlatformSpendPipeline = StaticPipelineDefinition<
  PlatformUsageWriteRequestedEvent,
  Record<string, Projection>,
  { name: "requestPlatformUsageWrite"; payload: PlatformUsageWriteRequest & CommandEnvelope }
>;

export function buildModelProviderPlatformSpendPipeline({
  ledger,
}: {
  ledger: Pick<ModelProviderUsageMeteringService, "writeHandedOff">;
}): ModelProviderPlatformSpendPipeline {
  return definePipeline({
    name: MODEL_PROVIDER_PLATFORM_SPEND_PIPELINE_NAME,
    aggregate: defineAggregate({ type: MODEL_PROVIDER_PLATFORM_USAGE_AGGREGATE_TYPE }),
  })
    .withEvents([platformUsageWriteRequestedEventSchema])
    .withCommand("requestPlatformUsageWrite", RequestPlatformUsageWriteCommand)
    .withProcessManager(MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME, (pm) =>
      pm
        .state(platformSpendStateSchema, PLATFORM_SPEND_INITIAL_STATE)
        .intent(WRITE_PLATFORM_USAGE_INTENT, platformUsageWriteRequestSchema, ({ entry }) =>
          ledger.writeHandedOff({ entry }),
        )
        .on(platformUsageWriteRequestedEventSchema, onPlatformUsageWriteRequested)
        .outbox({
          maxAttempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
          retryDelayMs: providerUsageRetryDelayMs,
          concurrency: 4,
        }),
    )
    .build();
}

export const modelProviderPlatformSpendEventing = defineEventingModule({
  pipeline: MODEL_PROVIDER_PLATFORM_SPEND_PIPELINE_NAME,
  build: ({ app }: EventingSetup<ModelProviderRepositories, ModelProviderModule>) =>
    app.platformSpendPipeline(),
  connect: ({ app, commands }) => app.connectPlatformSpendCommands(commands),
});
