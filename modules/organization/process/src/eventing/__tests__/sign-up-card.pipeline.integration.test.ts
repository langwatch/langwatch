/**
 * @vitest-environment node
 * The card's ordered lane (ADR-228): two events for one card sent together are synced one after
 * the other on the group queue, so neither save overwrites the other. The in-memory queue (dev and
 * tests) has no per-aggregate order, so the scenario runs over Redis only.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { randomUUID } from "node:crypto";

import {
  createEventingGroupQueueFactory,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { MemoryBlockedSignUpChannel } from "../../channels/memory/memory.blocked-sign-up.channel.ts";
import { MemorySignUpCardChannel } from "../../channels/memory/memory.sign-up-card.channel.ts";
import { FaultySignUpCardStore } from "../../repositories/memory/__tests__/support/faulty-sign-up-card-store.ts";
import { SignUpCardService } from "../../services/sign-up-card.service.ts";
import { buildSignUpCardPipeline } from "../sign-up-card.pipeline.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const QUEUE_PREFIX = "test/sign-up-card";
const START = Temporal.Instant.from("2026-12-09T09:00:00Z");

type QueueFactory = NonNullable<
  NonNullable<ConstructorParameters<typeof EventSourcing>[0]>["queueFactory"]
>;

function lane({ queueFactory }: { queueFactory: QueueFactory }) {
  const cards = FaultySignUpCardStore.create();
  // Each read waits, so two syncs running at once would both read the old row.
  cards.readDelayMs = 50;
  const channel = MemorySignUpCardChannel.create();
  const service = SignUpCardService.create({
    cards,
    channel,
    blockedSignUps: MemoryBlockedSignUpChannel.create(),
    appUrl: "https://app.langwatch.ai",
    now: () => START,
    logger: createTestLogger().logger,
  });
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
    executionTarget: "worker",
    consumersEnabled: true,
    queueFactory,
    queueName: `${QUEUE_PREFIX}/${randomUUID().slice(0, 8)}`,
  });
  const registered = eventing.register(
    buildSignUpCardPipeline({
      cards: {
        sync: (input) => service.sync(input),
        recordBlocked: (input) => service.recordBlocked(input),
        recordAccount: async () => undefined,
        recordJoined: async () => undefined,
      },
    }),
  );
  service.connect(registered.commands.recordSignUpCardEvent!);
  return { cards, channel, service, eventing };
}

function scenarios({ queueFactory }: { queueFactory: () => QueueFactory }) {
  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("syncs two events sent together for one card one after the other", async () => {
    const { cards, channel, service, eventing } = lane({ queueFactory: queueFactory() });
    try {
      await Promise.all([
        service.record({
          email: "sam@acme.example",
          details: { aliasEmail: "sam+1@acme.example" },
          event: { eventKey: "alias:1", kind: "alias", door: "email" },
        }),
        service.record({
          email: "sam+2@acme.example",
          details: { aliasEmail: "sam+2@acme.example" },
          event: { eventKey: "alias:2", kind: "alias", door: "email" },
        }),
      ]);

      await vi.waitFor(
        () => {
          const [row] = [...cards.rows.values()];
          expect(row?.state?.appliedKeys).toHaveLength(2);
          expect(channel.posted[0]?.lines).toHaveLength(2);
        },
        { timeout: 15_000, interval: 100 },
      );
      expect(channel.posted).toHaveLength(1);
    } finally {
      await eventing.close();
    }
  }, 30_000);
}

describe("given the signup_card lane", () => {
  describe.skipIf(!redisUrl)("and its jobs on the group queue over Redis", () => {
    let redis: RedisConnection;

    beforeAll(() => {
      redis = new RedisConnectionService().connect({
        url: redisUrl,
        clusterEndpoints: undefined,
        dbIndex: undefined,
      })!;
    });

    afterEach(async () => {
      // Scoped to this suite's own queues, never flushdb().
      const keys = await redis.keys(`{${QUEUE_PREFIX}/*`);
      if (keys.length > 0) await redis.del(...keys);
    });

    afterAll(async () => {
      await redis.quit();
    });

    scenarios({ queueFactory: () => createEventingGroupQueueFactory({ dependencies: { redis } }) });
  });
});
