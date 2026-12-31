import { ClickHouseWritesHeldError } from "@langwatch/clickhouse-client";
import { HandledError } from "@langwatch/handled-error";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DispatchError } from "../../../queues/dispatchError.ts";
import {
  type PilotState,
  pilotDefinition,
  pilotEvent,
  pilotRef,
  T0,
} from "../../__tests__/helpers/pilotProcess.fixture.ts";
import { ProcessManagerService } from "../../processManagerService.ts";
import { InMemoryProcessStore } from "../../stores/inMemoryProcessStore.ts";
import { OutboxDispatcherService } from "../outboxDispatcherService.ts";

const MESSAGE_KEY = "dispatch:turn_1:1";
const MAX_ATTEMPTS = 3;

/** Shaped as process-stores' refusal for a statement no slot freed for in time. */
class Overloaded extends HandledError {
  constructor() {
    super("clickhouse_overloaded", "Too many queries in flight", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
    });
  }
}

class RateLimitedRefusal extends HandledError {
  constructor() {
    super("rate_limited", "Too many requests", { httpStatus: 429, fault: "platform" });
  }
}

const serverOutOfMemory = () =>
  Object.assign(new Error("Memory limit (total) exceeded: would use 30.00 GiB"), {
    code: "241",
    type: "MEMORY_LIMIT_EXCEEDED",
  });

const rateLimited = () =>
  new DispatchError({ message: "HTTP 429", retryable: true, rateLimited: true });

async function pendingMessage() {
  const store = InMemoryProcessStore.createForTesting();
  const service = new ProcessManagerService<PilotState>({ definition: pilotDefinition, store });
  await service.handleEvent({ envelope: pilotEvent({ eventId: "evt_start" }), now: T0 });
  return store;
}

async function messageOf(store: InMemoryProcessStore) {
  const [message] = await store.findMessagesByRef({ ref: pilotRef });
  return message!;
}

/** Offers the message whenever it is due, until it is delivered or retired, or `rounds` pass. */
async function driveUntilSettled({
  dispatcher,
  store,
  rounds,
}: {
  dispatcher: OutboxDispatcherService;
  store: InMemoryProcessStore;
  rounds: number;
}) {
  const dead: string[] = [];
  for (let round = 0; round < rounds; round++) {
    const message = await messageOf(store);
    if (message.status !== "pending") break;
    const report = await dispatcher.runOnce({ now: Math.max(message.nextAttemptAt, T0) + 1 });
    dead.push(...report.dead);
  }
  return { dead, message: await messageOf(store) };
}

describe("OutboxDispatcherService capacity waits", () => {
  let store: InMemoryProcessStore;

  beforeEach(async () => {
    store = await pendingMessage();
  });

  describe("given a handler refused for want of a ClickHouse statement slot", () => {
    describe("when the refusals outnumber the message's delivery attempts", () => {
      /** @scenario "A message refused by ClickHouse for want of a statement slot is never dead-lettered" */
      it("delivers the message once a slot frees, never retiring it or logging an attempt", async () => {
        const handler = vi.fn();
        for (let i = 0; i < MAX_ATTEMPTS * 3; i++) handler.mockRejectedValueOnce(new Overloaded());
        handler.mockResolvedValueOnce(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          maxAttempts: MAX_ATTEMPTS,
        });

        const { dead, message } = await driveUntilSettled({ dispatcher, store, rounds: 20 });

        expect(dead).toEqual([]);
        expect(message.status).toBe("dispatched");
        expect(handler).toHaveBeenCalledTimes(MAX_ATTEMPTS * 3 + 1);
        expect(
          store.findFailedAttempts({
            processName: message.processName,
            projectId: message.projectId,
            messageKey: MESSAGE_KEY,
          }),
        ).toEqual([]);
      });
    });
  });

  describe("given a receiver that answers HTTP 429", () => {
    describe("when the rate limits outnumber the message's delivery attempts", () => {
      /** @scenario "A rate-limited delivery is never dead-lettered" */
      it("delivers the message once the receiver accepts it", async () => {
        const handler = vi.fn();
        for (let i = 0; i < MAX_ATTEMPTS * 3; i++) handler.mockRejectedValueOnce(rateLimited());
        handler.mockResolvedValueOnce(undefined);
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": handler },
          maxAttempts: MAX_ATTEMPTS,
        });

        const { dead, message } = await driveUntilSettled({ dispatcher, store, rounds: 20 });

        expect(dead).toEqual([]);
        expect(message.status).toBe("dispatched");
      });

      it("reads a 429 carried as a handled error's status the same way", async () => {
        const refusal = new RateLimitedRefusal();
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockRejectedValue(refusal) },
          maxAttempts: 1,
        });

        const report = await dispatcher.runOnce({ now: T0 + 1 });

        expect(report.dead).toEqual([]);
        expect(report.retried).toEqual([MESSAGE_KEY]);
      });
    });
  });

  describe("given two messages refused for want of a statement slot in one burst", () => {
    describe("when their next delivery times are scheduled", () => {
      /** @scenario "The messages one refusal burst refused come back at different times" */
      it("waits each at least two seconds and spreads them apart", async () => {
        const other = await pendingMessage();
        const refuse = { "worker-dispatch": vi.fn().mockRejectedValue(new Overloaded()) };
        await new OutboxDispatcherService({ store, handlers: refuse, random: () => 0 }).runOnce({
          now: T0 + 1,
        });
        await new OutboxDispatcherService({
          store: other,
          handlers: refuse,
          random: () => 0.9,
        }).runOnce({ now: T0 + 1 });

        const first = (await messageOf(store)).nextAttemptAt - (T0 + 1);
        const second = (await messageOf(other)).nextAttemptAt - (T0 + 1);
        expect(first).toBeGreaterThanOrEqual(2_000);
        expect(second).toBeGreaterThanOrEqual(2_000);
        expect(second).not.toBe(first);
        expect(second).toBeLessThan(4_000);
      });
    });
  });

  describe("given a message that has waited ten minutes", () => {
    describe("when it is refused for want of a statement slot", () => {
      /** @scenario "A capacity wait grows with how long the message has waited" */
      it("waits longer than a fresh one, between one and two minutes", async () => {
        const refuse = { "worker-dispatch": vi.fn().mockRejectedValue(new Overloaded()) };
        const fresh = await pendingMessage();
        await new OutboxDispatcherService({
          store: fresh,
          handlers: refuse,
          random: () => 0.5,
        }).runOnce({ now: T0 + 1 });
        const tenMinutes = T0 + 10 * 60_000;
        await new OutboxDispatcherService({ store, handlers: refuse, random: () => 0.5 }).runOnce({
          now: tenMinutes,
        });

        const freshWait = (await messageOf(fresh)).nextAttemptAt - (T0 + 1);
        const olderWait = (await messageOf(store)).nextAttemptAt - tenMinutes;
        expect(olderWait).toBeGreaterThan(freshWait);
        expect(olderWait).toBeGreaterThanOrEqual(60_000);
        expect(olderWait).toBeLessThanOrEqual(120_000);
      });
    });
  });

  describe("given a ClickHouse server out of memory", () => {
    /** @scenario "A ClickHouse out of memory waits at least thirty seconds" */
    it("offers the message again no sooner than thirty seconds later", async () => {
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": vi.fn().mockRejectedValue(serverOutOfMemory()) },
        maxAttempts: 1,
        random: () => 0,
      });

      const report = await dispatcher.runOnce({ now: T0 + 1 });

      expect(report.dead).toEqual([]);
      expect((await messageOf(store)).nextAttemptAt - (T0 + 1)).toBeGreaterThanOrEqual(30_000);
    });
  });

  describe("given an organization whose writes are held while it moves between servers", () => {
    describe("when its message is delivered more often than it has attempts", () => {
      /** @scenario "An outbox message for a held organization is released with no attempt used" */
      it("offers it again within seconds, never retiring it or logging an attempt", async () => {
        const held = new Error("the store refused", {
          cause: new ClickHouseWritesHeldError("org_1"),
        });
        const dispatcher = new OutboxDispatcherService({
          store,
          handlers: { "worker-dispatch": vi.fn().mockRejectedValue(held) },
          maxAttempts: 1,
          random: () => 0.9,
        });

        const { dead, message } = await driveUntilSettled({ dispatcher, store, rounds: 5 });
        const tenMinutes = T0 + 10 * 60_000;
        await dispatcher.runOnce({ now: tenMinutes });

        expect(dead).toEqual([]);
        expect(message).toMatchObject({ status: "pending", attempts: 0 });
        expect((await messageOf(store)).nextAttemptAt - tenMinutes).toBeLessThanOrEqual(2_000);
        expect(
          store.findFailedAttempts({
            processName: message.processName,
            projectId: message.projectId,
            messageKey: MESSAGE_KEY,
          }),
        ).toEqual([]);
      });
    });
  });

  describe("given a message that failed six times before its organization's writes are held", () => {
    /** @scenario "An outbox message for a held organization is released with no attempt used" */
    it("offers it again within seconds, and not after the backoff of its failures", async () => {
      const handler = vi.fn().mockRejectedValue(new ClickHouseWritesHeldError("org_1"));
      for (let i = 0; i < 6; i++) handler.mockRejectedValueOnce(new Error("broken"));
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": handler },
        maxAttempts: 20,
        random: () => 0.9,
      });
      await driveUntilSettled({ dispatcher, store, rounds: 6 });
      const heldAt = (await messageOf(store)).nextAttemptAt + 1;

      await dispatcher.runOnce({ now: heldAt });

      expect((await messageOf(store)).nextAttemptAt - heldAt).toBeLessThanOrEqual(2_000);
    });
  });

  describe("given a handler that could not read what it must check first", () => {
    /** @scenario "A delivery that could not read what it must check first is never dead-lettered" */
    it("delivers the message once it can be read, each wait at least thirty seconds", async () => {
      const handler = vi.fn();
      const unread = new DispatchError({
        message: "the privacy policy could not be read",
        retryable: true,
        awaitsCheck: true,
      });
      for (let i = 0; i < MAX_ATTEMPTS * 3; i++) handler.mockRejectedValueOnce(unread);
      handler.mockResolvedValueOnce(undefined);
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": handler },
        maxAttempts: MAX_ATTEMPTS,
        random: () => 0,
      });

      await dispatcher.runOnce({ now: T0 + 1 });
      expect(await messageOf(store)).toMatchObject({ attempts: 0, status: "pending" });
      expect((await messageOf(store)).nextAttemptAt - (T0 + 1)).toBeGreaterThanOrEqual(30_000);

      const { dead, message } = await driveUntilSettled({ dispatcher, store, rounds: 20 });
      expect(dead).toEqual([]);
      expect(message.status).toBe("dispatched");
    });
  });

  describe("given a failure that names no capacity refusal", () => {
    /** @scenario "A failure that is not about capacity still spends its attempts" */
    it("retires the message once its attempts run out", async () => {
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": vi.fn().mockRejectedValue(new Error("always broken")) },
        maxAttempts: MAX_ATTEMPTS,
      });

      const { dead, message } = await driveUntilSettled({ dispatcher, store, rounds: 10 });

      expect(dead).toEqual([MESSAGE_KEY]);
      expect(message.status).toBe("dead");
    });
  });

  describe("given a handler refused for want of a slot five seconds into the drain", () => {
    /** @scenario "A capacity wait starts when the refusal happened" */
    it("waits at least two seconds from the refusal, not from the drain's start", async () => {
      let wallMs = 0;
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: {
          "worker-dispatch": vi.fn(async () => {
            wallMs += 5_000;
            throw new Overloaded();
          }),
        },
        clock: () => wallMs,
        random: () => 0,
      });

      await dispatcher.runOnce({ now: T0 + 1 });

      expect((await messageOf(store)).nextAttemptAt).toBeGreaterThanOrEqual(T0 + 1 + 5_000 + 2_000);
    });
  });

  describe("given a refusal right after an earlier message took five seconds in the same drain", () => {
    /** @scenario "A capacity wait starts when the refusal happened" */
    it("counts the earlier message's time before the wait", async () => {
      const service = new ProcessManagerService<PilotState>({ definition: pilotDefinition, store });
      await service.handleEvent({
        envelope: pilotEvent({
          eventId: "evt_other",
          processKey: "conv_2",
          payload: { turnId: "turn_2" },
        }),
        now: T0,
      });
      let wallMs = 0;
      let calls = 0;
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: {
          "worker-dispatch": vi.fn(async () => {
            calls += 1;
            if (calls === 1) {
              wallMs += 5_000;
              return;
            }
            throw new Overloaded();
          }),
        },
        clock: () => wallMs,
        random: () => 0,
      });

      await dispatcher.runOnce({ now: T0 + 1 });

      const pending = (await store.findMessagesByRef({ ref: pilotRef }))
        .concat(await store.findMessagesByRef({ ref: { ...pilotRef, processKey: "conv_2" } }))
        .filter((message) => message.status === "pending");
      expect(pending).toHaveLength(1);
      expect(pending[0]!.nextAttemptAt).toBeGreaterThanOrEqual(T0 + 1 + 5_000 + 2_000);
    });
  });

  describe("given a retryable wrapper whose cause is an HTTP 429 refusal", () => {
    /** @scenario "A rate limit a wrapper keeps as its cause waits like any rate limit" */
    it("waits without spending the attempt", async () => {
      const wrapped = new DispatchError({
        message: "query refused",
        retryable: true,
        cause: new RateLimitedRefusal(),
      });
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": vi.fn().mockRejectedValue(wrapped) },
        maxAttempts: 1,
      });

      const report = await dispatcher.runOnce({ now: T0 + 1 });

      expect(report.dead).toEqual([]);
      expect((await messageOf(store)).attempts).toBe(0);
    });

    /** @scenario "A rate limit a wrapper keeps as its cause waits like any rate limit" */
    it("still retires the message when the wrapper refused a retry", async () => {
      const wrapped = new DispatchError({
        message: "refused for good",
        retryable: false,
        cause: new RateLimitedRefusal(),
      });
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: { "worker-dispatch": vi.fn().mockRejectedValue(wrapped) },
        maxAttempts: 5,
      });

      const report = await dispatcher.runOnce({ now: T0 + 1 });

      expect(report.dead).toEqual([MESSAGE_KEY]);
    });
  });
});
