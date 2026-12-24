/**
 * @vitest-environment node
 * Several outboxes behind one calm gate, over the real dispatcher and worker: one outbox's
 * trouble is never another's.
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryProcessStore } from "../../stores/inMemoryProcessStore.ts";
import type { NewOutboxMessage, ProcessCommit } from "../../stores/processStore.types.ts";
import { DatabasePressureGate } from "../databasePressureGate.ts";
import { type IntentHandler, OutboxDispatcherService } from "../outboxDispatcherService.ts";
import { ProcessOutboxWorker } from "../processOutboxWorker.ts";

const PROJECT = "project-1";
const waitOptions = { timeout: 5_000, interval: 10 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function backlog({
  processName,
  messages,
}: {
  processName: string;
  messages: number;
}): ProcessCommit<{ seeded: true }> {
  const rows: NewOutboxMessage[] = Array.from({ length: messages }, (_, index) => ({
    messageKey: `shared-${String(index).padStart(3, "0")}`,
    intentType: "test.run",
    payload: { index },
    traceCarrier: {},
  }));
  return {
    ref: { processName, projectId: PROJECT, processKey: "trigger-1" },
    tenantId: "tenant-1",
    sourceEventId: "event-1",
    expectedRevision: 0,
    state: { seeded: true },
    nextWakeAt: null,
    messages: rows,
    now: Date.now(),
  };
}

/** Outboxes over one in-memory store and one gate whose probe always answers at once. */
function sharedGate({ maxLimit, now }: { maxLimit: number; now?: () => number }) {
  const { logger } = createTestLogger();
  const store = InMemoryProcessStore.createForTesting();
  const gate = new DatabasePressureGate({
    probe: () => Promise.resolve(),
    mode: "enforce",
    logger,
    maxLimit,
    ...(now === undefined ? {} : { now }),
  });
  const workers: ProcessOutboxWorker[] = [];
  const outbox = async ({
    processName,
    messages,
    handler,
  }: {
    processName: string;
    messages: number;
    handler: IntentHandler;
  }): Promise<void> => {
    expect((await store.commit(backlog({ processName, messages }))).outcome).toBe("committed");
    const dispatcher = new OutboxDispatcherService({
      store,
      processNames: [processName],
      concurrency: 1,
      admission: gate,
      handlers: { "test.run": handler },
    });
    const worker = new ProcessOutboxWorker({
      dispatcher,
      logger,
      name: processName,
      batchSize: 10,
      intervalMs: 20,
      jitter: () => 0,
      admission: gate,
    });
    workers.push(worker);
    worker.start();
  };
  return { gate, outbox, workers };
}

let stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops) await stop();
  stops = [];
  vi.restoreAllMocks();
});

describe("outboxes sharing one calm database pressure gate", () => {
  describe("given one outbox whose handler never settles", () => {
    /** @scenario "A drain that never settles holds nothing back from the other outboxes" */
    it("delivers every message of the healthy outbox beside it", async () => {
      const { outbox, workers } = sharedGate({ maxLimit: 4 });
      let unblock: () => void = () => {};
      const blocked = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      let delivered = 0;
      stops.push(async () => {
        unblock();
        for (const worker of workers) await worker.stop();
      });

      await outbox({ processName: "hung", messages: 3, handler: () => blocked });
      await outbox({
        processName: "healthy",
        messages: 30,
        handler: async () => {
          delivered += 1;
        },
      });

      await vi.waitFor(() => expect(delivered).toBe(30), waitOptions);
    });
  });

  describe("given an outbox whose hung deliveries fill the whole bound", () => {
    /** @scenario "A bound full of hung deliveries still lets one intent start each maximum pause" */
    it("starts one intent of the outbox beside it every thirty seconds", async () => {
      let skippedMs = 0;
      const { gate, outbox, workers } = sharedGate({
        maxLimit: 1,
        now: () => performance.now() + skippedMs,
      });
      let unblock: () => void = () => {};
      const blocked = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      let delivered = 0;
      stops.push(async () => {
        unblock();
        for (const worker of workers) await worker.stop();
      });
      await outbox({ processName: "hung", messages: 1, handler: () => blocked });
      await vi.waitFor(() => expect(gate.snapshot().inFlight).toBe(1), waitOptions);

      await outbox({
        processName: "healthy",
        messages: 3,
        handler: async () => {
          delivered += 1;
        },
      });

      for (const expected of [0, 1, 2]) {
        await sleep(100);
        expect(delivered).toBe(expected);
        skippedMs += 30_000;
        await vi.waitFor(() => expect(delivered).toBe(expected + 1), waitOptions);
      }
    });
  });

  describe("given six backlogged outboxes and one with a single message", () => {
    /** @scenario "Backlogged outboxes do not starve a quiet one on a calm database" */
    it("delivers the single message while the backlogs are still draining", async () => {
      const { outbox, workers } = sharedGate({ maxLimit: 32 });
      stops.push(async () => {
        for (const worker of workers) await worker.stop();
      });
      let backlogged = 0;
      let single = 0;
      for (let index = 0; index < 6; index += 1) {
        await outbox({
          processName: `backlog-${index}`,
          messages: 200,
          handler: async () => {
            backlogged += 1;
            await sleep(5);
          },
        });
      }
      await sleep(300);

      await outbox({
        processName: "single",
        messages: 1,
        handler: async () => {
          single += 1;
        },
      });

      await vi.waitFor(() => expect(single).toBe(1), { timeout: 2_000, interval: 10 });
      expect(backlogged).toBeLessThan(6 * 200);
    });
  });
});
