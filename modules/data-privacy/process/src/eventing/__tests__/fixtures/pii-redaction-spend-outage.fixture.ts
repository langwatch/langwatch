/**
 * One paid organization calling the PII model through the module, its spend pipeline registered
 * on a runtime whose queue and process store a case supplies. The outbox runs on a test clock.
 */
import { randomUUID } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  buildIntentHandlers,
  createTenantId,
  EventSourcing,
  type EventSourcingOptions,
  OutboxDispatcherService,
  type OutboxMessageRecord,
  type ProcessRef,
  type ProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory, SteppedQueue } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  createDataPrivacyTestApp,
  dataPrivacyTestPlacement,
} from "../../../app/__tests__/data-privacy.fixture.ts";
import { MemoryGoogleDlpChannel } from "../../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPiiRedactionModelChannel } from "../../../channels/memory/memory.pii-redaction-model.channel.ts";
import { MemoryDataPrivacyRepositories } from "../../../repositories/memory/memory.data-privacy.repositories.ts";
import { PII_REDACTION_MODEL_FLAG } from "../../../rules/pii-redaction-model.rules.ts";
import { piiRedactionSpendEventing } from "../../pii-redaction-spend.pipeline.ts";

const MODEL_ENDPOINT = "http://pii-redaction-model:8080";
const TEXT = "Maria Lopez asked about her order.";
const MODEL_ANSWER = {
  kind: "detected" as const,
  results: [
    {
      status: "processed" as const,
      raw_response: { anonymized: "<PERSON> asked about her order.", results: [] },
    },
  ],
};

/**
 * The shared queue with an outage in a case's hands: down, it refuses every send unstored; slow,
 * it answers none until `landLate` stages them all, after their callers gave up.
 */
export class FailingQueue extends SteppedQueue {
  isDown = false;
  isSlow = false;
  refusedSends = 0;
  readonly #late: (() => Promise<void>)[] = [];

  override async send(...input: Parameters<SteppedQueue["send"]>): Promise<void> {
    if (this.isSlow) {
      return new Promise((resolve) => {
        this.#late.push(async () => resolve(await super.send(...input)));
      });
    }
    if (this.isDown) {
      this.refusedSends += 1;
      throw new Error("Connection is closed.");
    }
    await super.send(...input);
  }

  /** The slow sends reach the queue at last; how many there were. */
  async landLate(): Promise<number> {
    this.isSlow = false;
    const late = this.#late.splice(0);
    for (const land of late) await land();
    return late.length;
  }
}

async function paidApp({ organizationId, projectId }: { organizationId: string; projectId: string }) {
  const model = MemoryPiiRedactionModelChannel.create({ endpoint: MODEL_ENDPOINT });
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => key === PII_REDACTION_MODEL_FLAG,
      }),
      permissions: createApiFixture<AuthzApi>(),
      entitlements: createApiFixture<EntitlementApi>(),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => true,
      }),
    },
    placements: [dataPrivacyTestPlacement({ organizationId, projectId })],
    settings: { isSaas: true, piiRedactionModelEndpoint: MODEL_ENDPOINT },
    channels: async () => ({
      presidio: MemoryPiiRedactionModelChannel.create({ endpoint: "http://analyser:8080" }),
      piiRedactionModel: model,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  return { app, model };
}

/** The module over the given stores, as a process composes it; `eventStore` outlives a process. */
export async function paidPiiCaller({
  processStore,
  queueFactory,
  queueName,
  eventStore = EventStoreMemory.createForTesting(),
  organizationId = `organization-${randomUUID()}`,
}: {
  processStore: ProcessStore;
  queueFactory: NonNullable<EventSourcingOptions["queueFactory"]>;
  queueName?: string;
  eventStore?: ReturnType<typeof EventStoreMemory.createForTesting>;
  organizationId?: string;
}) {
  const projectId = `project-of-${organizationId}`;
  const { app, model } = await paidApp({ organizationId, projectId });
  const definition = piiRedactionSpendEventing.build({
    app,
    repositories: MemoryDataPrivacyRepositories.create(),
    processStore,
    participation: "consume",
  });
  const eventing = new EventSourcing({
    eventStore,
    processStore,
    queueFactory,
    // The outbox is driven by `drainOutbox` alone, so a case decides when a retry comes due.
    processManagerMode: "producer-only",
    ...(queueName ? { queueName } : {}),
  });
  const registered = eventing.register(definition);
  piiRedactionSpendEventing.connect?.({ app, commands: registered.commands });

  return {
    organizationId,
    eventing,
    eventStore,
    redact: ({ requestKey }: { requestKey: string }) => {
      model.answerWith(MODEL_ANSWER);
      return app.redactPii({ organizationId, projectId, requestKey, text: TEXT });
    },
    /** The organization's stored priced facts: what the spend ledger is written from. */
    pricedFacts: async (): Promise<PiiRedactionSpendPricedEventData[]> => {
      const events = await eventStore.getEvents({
        aggregateId: organizationId,
        context: { tenantId: createTenantId(organizationId) },
        aggregateType: PII_REDACTION_SPEND_AGGREGATE_TYPE,
      });
      return events.map((event) => piiRedactionSpendPricedEventDataSchema.parse(event.data));
    },
    ...outboxClock({ processStore, definition }),
  };
}

/** Runs every outbox the pipeline declares, `everyMs` of test time apart. */
function outboxClock({
  processStore,
  definition,
}: {
  processStore: ProcessStore;
  definition: ReturnType<typeof piiRedactionSpendEventing.build>;
}) {
  const outboxes = [...definition.processManagers].map(
    ([processName, { config }]) =>
      new OutboxDispatcherService({
        store: processStore,
        handlers: buildIntentHandlers(config),
        processNames: [processName],
        ...(config.outbox?.maxAttempts ? { maxAttempts: config.outbox.maxAttempts } : {}),
        ...(config.outbox?.retryDelayMs ? { retryDelayMs: config.outbox.retryDelayMs } : {}),
      }),
  );
  // Remembers where each kept fact went, so a case can read its outbox message back.
  const kept: ProcessRef[] = [];
  const append = processStore.appendIntents.bind(processStore);
  processStore.appendIntents = (input) => {
    kept.push(input.ref);
    return append(input);
  };
  let clock = Date.now();
  return {
    /** The outbox message of every fact a call kept, as the store holds it now. */
    keptMessages: async (): Promise<OutboxMessageRecord[]> =>
      (await Promise.all(kept.map((ref) => processStore.findMessagesByRef({ ref })))).flat(),
    drainOutbox: async ({ passes = 1, everyMs = 31 * 60_000 } = {}): Promise<void> => {
      for (let pass = 0; pass < passes; pass += 1) {
        clock += everyMs;
        for (const outbox of outboxes) await outbox.runOnce({ now: clock, limit: 50 });
      }
    },
  };
}
