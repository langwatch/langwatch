import {
  type PiiChecksMaximumNoticedEventData,
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  PII_REDACTION_SPEND_PIPELINE_NAME,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
/**
 * data-privacy's priced PII redaction calls (ADR-201), each one spend row by gateway's subscriber,
 * and its checks' maximum notices for nurturing. The outbox resends a refused fact (ADR-250 d. 10).
 * Spec: modules/data-privacy/specs/pii-redaction-billing.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
  providerUsageRetryDelayMs,
} from "@langwatch/gateway-contract";

import type { DataPrivacyModule } from "../app/data-privacy.app.ts";
import type { DataPrivacyRepositories } from "../repositories/data-privacy.repositories.ts";
import type { PiiRedactionSpendTotalRepository } from "../repositories/pii-redaction-spend-total.repository.ts";
import type { PiiRedactionSpendService } from "../services/pii-redaction-spend.service.ts";
import { piiRedactionSpendTotalProjection } from "./pii-redaction-spend-total.projection.ts";
import {
  type PiiChecksMaximumNoticedEvent,
  piiChecksMaximumNoticedEventSchema,
  type PiiRedactionSpendPricedEvent,
  piiRedactionSpendPricedEventSchema,
  RecordPiiChecksMaximumNoticedCommand,
  RecordPiiRedactionSpendPricedCommand,
} from "./pii-redaction-spend.commands.ts";
import {
  PII_REDACTION_SPEND_INITIAL_STATE,
  PII_REDACTION_SPEND_PROCESS_NAME,
  PII_REDACTION_SPEND_PRUNE_INTENT,
  PII_REDACTION_SPEND_PRUNE_INTERVAL_MS,
  piiRedactionSpendPruneSchema,
  piiRedactionSpendPruneWake,
  piiRedactionSpendStateSchema,
  RECORD_PII_REDACTION_SPEND_INTENT,
} from "./pii-redaction-spend.process.ts";

export type PiiRedactionSpendPipeline = StaticPipelineDefinition<
  PiiRedactionSpendPricedEvent | PiiChecksMaximumNoticedEvent,
  Record<string, Projection>,
  | { name: "recordSpendPriced"; payload: PiiRedactionSpendPricedEventData }
  | { name: "recordChecksMaximumNoticed"; payload: PiiChecksMaximumNoticedEventData }
>;

export function buildPiiRedactionSpendPipeline({
  spendTotals,
  spend,
  pruneRecorded,
}: {
  spendTotals: PiiRedactionSpendTotalRepository;
  spend: Pick<PiiRedactionSpendService, "recordKept">;
  /** Deletes the outbox's recorded rows once they are old. */
  pruneRecorded: () => Promise<void>;
}): PiiRedactionSpendPipeline {
  return definePipeline({
    name: PII_REDACTION_SPEND_PIPELINE_NAME,
    aggregate: defineAggregate({ type: PII_REDACTION_SPEND_AGGREGATE_TYPE }),
  })
    .withEvents([piiRedactionSpendPricedEventSchema, piiChecksMaximumNoticedEventSchema])
    .withPostgresProjection(piiRedactionSpendTotalProjection({ store: spendTotals }))
    .withCommand("recordSpendPriced", RecordPiiRedactionSpendPricedCommand)
    .withCommand("recordChecksMaximumNoticed", RecordPiiChecksMaximumNoticedCommand)
    .withProcessManager(PII_REDACTION_SPEND_PROCESS_NAME, (pm) =>
      pm
        .state(piiRedactionSpendStateSchema, PII_REDACTION_SPEND_INITIAL_STATE)
        .intent(RECORD_PII_REDACTION_SPEND_INTENT, piiRedactionSpendPricedEventDataSchema, (fact) =>
          spend.recordKept({ fact }),
        )
        .intent(PII_REDACTION_SPEND_PRUNE_INTENT, piiRedactionSpendPruneSchema, () =>
          pruneRecorded(),
        )
        .schedule({ everyMs: PII_REDACTION_SPEND_PRUNE_INTERVAL_MS })
        .onWake(piiRedactionSpendPruneWake)
        .outbox({
          maxAttempts: PROVIDER_USAGE_RETRY_MAX_ATTEMPTS,
          retryDelayMs: providerUsageRetryDelayMs,
          concurrency: 4,
        }),
    )
    .build();
}

export const piiRedactionSpendEventing = defineEventingModule({
  pipeline: PII_REDACTION_SPEND_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<DataPrivacyRepositories, DataPrivacyModule>) => {
    app.connectSpendOutbox({ processStore });
    return app.spendPipeline();
  },
  connect: ({ app, commands }) => app.connectSpendCommands(commands),
});
