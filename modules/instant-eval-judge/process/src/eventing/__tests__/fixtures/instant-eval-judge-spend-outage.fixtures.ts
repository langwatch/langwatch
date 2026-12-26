/**
 * A usage-billed organization's judge calls through the module, its spend pipeline registered on a
 * runtime whose queue and process store a case supplies. The outbox runs on a test clock.
 */
import { randomUUID } from "node:crypto";

import {
  buildIntentHandlers,
  createTenantId,
  EventSourcing,
  OutboxDispatcherService,
  type OutboxMessageRecord,
  type ProcessRef,
  type ProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory, SteppedQueue } from "@langwatch/eventing/testing";
import { INSTANT_EVAL_JUDGE_SPEND_AGGREGATE_TYPE } from "@langwatch/instant-eval-judge-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";

import { MemoryInstantEvalClassifierChannel } from "../../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import { InstantEvalJudgeModule } from "../../../app/instant-eval-judge.app.ts";
import { MemoryInstantEvalJudgeChannels } from "../../../channels/memory/memory.instant-eval-judge.channels.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { instantEvalJudgeSpendEventing } from "../../instant-eval-judge-spend.pipeline.ts";

/**
 * The shared queue with an outage in a case's hands: down, it refuses every send unstored; slow,
 * it answers none until `landLate` stages them all, after their callers gave up.
 */
class FailingQueue extends SteppedQueue {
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

async function judgeApp({
  organizationId,
  projectId,
}: {
  organizationId: string;
  projectId: string;
}) {
  const repositories = {
    ...MemoryInstantEvalJudgeRepositories.create(),
    projects: MemoryInstantEvalJudgeProjectRepository.create({
      rows: new Map([[projectId, { organizationId }]]),
    }),
  };
  const app = await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories,
    channels: {
      ...MemoryInstantEvalJudgeChannels.create(),
      classifier: MemoryInstantEvalClassifierChannel.create({
        answer: async ({ questions }) => ({
          verdicts: questions.map(({ id }) => ({ questionId: id, probability: 0.9 })),
          inputTokens: 1_000,
          isTextTruncated: false,
        }),
      }),
    },
    config: {
      classifierBaseUrl: undefined,
      classifierModel: undefined,
      globalTokensPerSecond: 300_000,
      tenantTokensPerSecond: 150_000,
      judgeRoutes: undefined,
      judgeRoutePricing: undefined,
      openAiBaseUrl: undefined,
      gatewayBaseUrl: undefined,
      isSaas: true,
      nodeEnvironment: "production",
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: SecretsResolver.over(SecretsChain.start({ environment: {} }).withEnv()).scopeTo(
      "instant-eval-judge",
      Object.values(InstantEvalJudgeModule.secrets),
    ),
  });
  return { app, repositories };
}

/** The module over the given process store, as a process composes it. */
export async function judgeCallerWith({ processStore }: { processStore: ProcessStore }) {
  const organizationId = `organization-${randomUUID()}`;
  const projectId = `project-of-${organizationId}`;
  const { app, repositories } = await judgeApp({ organizationId, projectId });
  const definition = instantEvalJudgeSpendEventing.build({
    app,
    repositories,
    processStore,
    participation: "consume",
  });
  const queue = new FailingQueue();
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore,
    queueFactory: (queued) => queue.serve(queued),
    // The outbox is driven by `drainOutbox` alone, so a case decides when a retry comes due.
    processManagerMode: "producer-only",
  });
  const registered = eventing.register(definition);
  instantEvalJudgeSpendEventing.connect?.({ app, commands: registered.commands });

  return {
    organizationId,
    queue,
    eventing,
    judge: ({ requestKey }: { requestKey: string }) =>
      app.judge({
        projectId,
        text: "Is the answer polite?",
        questions: [{ id: "verdict", kind: "boolean", instructions: "The answer is polite" }],
        requestKey,
      }),
    /** A judged query's or a run's spend, recorded through the judge under its own request id. */
    recordSpend: ({ requestId }: { requestId: string }) =>
      app.recordSpend({
        organizationId,
        projectId,
        requestId,
        inputTokens: 2_000,
        requests: 4,
        occurredAt: Date.now(),
      }),
    /** The request ids of the organization's stored priced facts. */
    pricedRequestIds: async (): Promise<string[]> => {
      const events = await eventStore.getEvents({
        aggregateId: organizationId,
        context: { tenantId: createTenantId(organizationId) },
        aggregateType: INSTANT_EVAL_JUDGE_SPEND_AGGREGATE_TYPE,
      });
      return events.map(({ data }) => String((data as { requestId?: unknown }).requestId));
    },
    spentNanoUsd: async () => (await app.getSpendTotal({ organizationId })).spendNanoUsd,
    ...outboxClock({ processStore, definition }),
  };
}

/** Runs every outbox the pipeline declares, `everyMs` of test time apart. */
function outboxClock({
  processStore,
  definition,
}: {
  processStore: ProcessStore;
  definition: ReturnType<typeof instantEvalJudgeSpendEventing.build>;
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
