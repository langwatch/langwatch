import type { DataPrivacyApi, DataPrivacyServerConfig } from "@langwatch/data-privacy-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineProjectionReplayStep } from "@langwatch/upgrade/step";

import { DataPrivacyModule } from "./app/data-privacy.app.ts";
import { dataPrivacyChannels } from "./channels/data-privacy-channels.registry.ts";
import { dataPrivacyFactsEventing } from "./eventing/data-privacy-facts.pipeline.ts";
import { PII_REDACTION_SPEND_TOTAL_PROJECTION_NAME } from "./eventing/pii-redaction-spend-total.projection.ts";
import { piiRedactionSpendEventing } from "./eventing/pii-redaction-spend.pipeline.ts";
import { dataPrivacyRepositories } from "./repositories/data-privacy-repositories.registry.ts";
import { dataPrivacyRest } from "./transport/data-privacy.rest.ts";
import { dataPrivacyTrpcTransport } from "./transport/data-privacy.trpc.ts";

export const dataPrivacyProcessModule: PublishedProcessModule<
  "data-privacy",
  DataPrivacyApi,
  DataPrivacyServerConfig
> = defineProcessModule("data-privacy")
  .withRepositories(dataPrivacyRepositories)
  .withChannels(dataPrivacyChannels)
  .withApi(DataPrivacyModule)
  .withTransports(dataPrivacyTrpcTransport, dataPrivacyRest)
  .withEventing(piiRedactionSpendEventing)
  .withEventing(dataPrivacyFactsEventing)
  // Every priced call since the pipeline began is in the log (ADR 002), so the totals refold whole.
  .withMigrations(({ replayer }) => [
    defineProjectionReplayStep({
      id: "data-privacy:replay-pii-redaction-spend-totals",
      description:
        "Fills each organisation's lifetime priced PII spend, which the Strict free allowance reads, from the spend log.",
      lane: PII_REDACTION_SPEND_TOTAL_PROJECTION_NAME,
      needsOldWritersGone: true,
      trailingPass: true,
      replayer,
    }),
  ]);
