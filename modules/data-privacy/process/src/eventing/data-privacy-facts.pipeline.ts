/**
 * data-privacy folds billing's usage-billed fact for the Strict free allowance (ADR 002), so it
 * calls no billing Api. Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import {
  USAGE_BILLING_CHANGED_EVENT_TYPE,
  usageBillingChangedEventDataSchema,
} from "@langwatch/enterprise-billing-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { DataPrivacyModule } from "../app/data-privacy.app.ts";
import type { DataPrivacyRepositories } from "../repositories/data-privacy.repositories.ts";
import type { PiiStrictFreeAllowanceService } from "../services/pii-strict-free-allowance.service.ts";

const DATA_PRIVACY_FACTS_PIPELINE_NAME = "data_privacy_facts" as const;

export type DataPrivacyFactsPipeline = StaticPipelineDefinition<never>;

export function buildDataPrivacyFactsPipeline({
  allowance,
}: {
  allowance: Pick<PiiStrictFreeAllowanceService, "usageBillingChanged">;
}): DataPrivacyFactsPipeline {
  return (
    definePipeline({
      name: DATA_PRIVACY_FACTS_PIPELINE_NAME,
      // `global`: this pipeline appends no events of its own; it only folds its peers'.
      aggregate: defineAggregate({ type: "global" }),
    })
      .withEvents([])
      // An upsert by key, the newest stamp winning: a redelivered or late fact changes nothing.
      .withPeerSubscriber("dataPrivacyUsageBillingChanged", {
        eventType: USAGE_BILLING_CHANGED_EVENT_TYPE,
        data: usageBillingChangedEventDataSchema,
        handle: ({ organizationId, usageBilled, paidPlan, occurredAt, fromCatchUp }) =>
          allowance.usageBillingChanged({
            organizationId,
            usageBilled,
            paidPlan: paidPlan ?? false,
            occurredAt,
            fromCatchUp,
          }),
      })
      .build()
  );
}

export const dataPrivacyFactsEventing = defineEventingModule({
  pipeline: DATA_PRIVACY_FACTS_PIPELINE_NAME,
  build: ({ app }: EventingSetup<DataPrivacyRepositories, DataPrivacyModule>) =>
    app.factsPipeline(),
});
