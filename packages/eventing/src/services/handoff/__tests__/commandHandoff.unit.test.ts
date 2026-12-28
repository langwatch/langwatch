/**
 * @vitest-environment node
 * A command sent after the queue drain has finished is recorded and re-sent.
 * See specs/background/queue-drain-send-gate.feature.
 */
import { QueueStagingClosedError, TenantBacklogFullError } from "@langwatch/group-queue";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Command, CommandHandler } from "../../../commands/command.ts";
import { defineCommandSchema } from "../../../commands/commandSchema.ts";
import { sealCommandClass } from "../../../commands/sealedCommand.ts";
import type { CommandType } from "../../../domain/commandType.ts";
import type { Event } from "../../../domain/types.ts";
import {
  type IntentHandler,
  OutboxDispatcherService,
} from "../../../process-manager/outbox/outboxDispatcherService.ts";
import { InMemoryProcessStore } from "../../../process-manager/stores/inMemoryProcessStore.ts";
import type { EventSourcedQueueProcessor } from "../../../queues/index.ts";
import { EventStoreMemory } from "../../../stores/eventStoreMemory.ts";
import { parseTestEvent, TEST_CONSTANTS } from "../../__tests__/testHelpers.ts";
import { EventSourcingService } from "../../eventSourcingService.ts";
import type { JobRegistryEntry } from "../../queues/queueManager.ts";
import { COMMAND_HANDOFF_PROCESS_NAME, HANDOFF_COMMAND_INTENT } from "../commandHandoff.ts";
import { HANDOFF_PROCESS_NAME, handoffLaneKindSchema } from "../failedHandoff.ts";

const pipelineName = TEST_CONSTANTS.PIPELINE_NAME;
const tenantId = "project-drain";
const COMMAND = "executeEvaluation";

const payloadSchema = z.object({
  tenantId: z.string(),
  aggregateId: z.string(),
  data: z.string().optional(),
});
type Payload = z.infer<typeof payloadSchema>;

class ExecuteHandler implements CommandHandler<Command<Payload>, Event> {
  static readonly schema = defineCommandSchema(
    "test.command.execute" as CommandType,
    payloadSchema,
  );

  static getAggregateId(payload: Payload): string {
    return payload.aggregateId;
  }

  async handle(): Promise<Event[]> {
    return [];
  }
}

type SharedQueue = EventSourcedQueueProcessor<Record<string, unknown>> & {
  send: ReturnType<typeof vi.fn>;
  sendBatch: ReturnType<typeof vi.fn>;
};

function sharedQueue(): SharedQueue {
  return {
    send: vi.fn().mockResolvedValue(undefined),
    sendBatch: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    waitUntilReady: vi.fn().mockResolvedValue(undefined),
  };
}

const drainFinished = () => new QueueStagingClosedError({ queueName: "global", operation: "send" });
const backlogFull = () => new TenantBacklogFullError({ queueName: "global", operation: "send" });

function processWith({
  queue,
  handoffStore,
  laneDelayMs,
}: {
  queue: SharedQueue;
  handoffStore: InMemoryProcessStore;
  laneDelayMs?: number;
}) {
  const service = new EventSourcingService<Event>({
    parseEvent: parseTestEvent,
    pipelineName,
    aggregateType: TEST_CONSTANTS.AGGREGATE_TYPE,
    allowedEventTypes: [TEST_CONSTANTS.EVENT_TYPE_1],
    eventStore: EventStoreMemory.createForTesting<Event>(),
    globalQueue: queue,
    globalJobRegistry: new Map<string, JobRegistryEntry>(),
    commandRegistrations: [
      sealCommandClass({
        name: COMMAND,
        handlerClass: ExecuteHandler,
        options: laneDelayMs === undefined ? undefined : { delay: laneDelayMs },
      }),
    ],
    handoffStore,
  });
  const redeliver: IntentHandler = ({ message }) => service.redeliverHandoff({ message });
  const dispatcher = new OutboxDispatcherService({
    store: handoffStore,
    handlers: { [HANDOFF_COMMAND_INTENT]: redeliver },
    processNames: [COMMAND_HANDOFF_PROCESS_NAME],
  });
  /** A worker from before command hand-offs: it hosts only the lane hand-off outbox. */
  const laneOnly = new OutboxDispatcherService({
    store: handoffStore,
    handlers: Object.fromEntries(handoffLaneKindSchema.options.map((kind) => [kind, redeliver])),
    processNames: [HANDOFF_PROCESS_NAME],
  });
  const sender = service.getCommandQueues().get(COMMAND);
  if (!sender) throw new Error("command sender missing");
  return {
    sender,
    drain: (now: number) => dispatcher.runOnce({ now }),
    drainLaneOnly: (now: number) => laneOnly.runOnce({ now }),
  };
}

function rows(store: InMemoryProcessStore) {
  return store.findMessagesByRef({
    ref: {
      processName: COMMAND_HANDOFF_PROCESS_NAME,
      projectId: tenantId,
      processKey: `${pipelineName}:command:${COMMAND}`,
    },
  });
}

const dedup = {
  makeId: (payload: Record<string, unknown>) => `exec:${String(payload.aggregateId)}`,
  ttlMs: 360_000,
  shouldSurviveDispatch: true,
};

describe("a command sent after the queue drain has finished", () => {
  describe("when the drain refused the send", () => {
    /** @scenario "A command sent after the drain has finished is recorded for re-send" */
    it("succeeds and records the command with its delay and dedup id", async () => {
      const queue = sharedQueue();
      queue.send.mockRejectedValue(drainFinished());
      const handoffStore = InMemoryProcessStore.createForTesting();
      const { sender } = processWith({ queue, handoffStore });

      await expect(
        sender.send({ tenantId, aggregateId: "eval-1" }, { delay: 30_000, deduplication: dedup }),
      ).resolves.toBeUndefined();

      const recorded = await rows(handoffStore);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.intentType).toBe(HANDOFF_COMMAND_INTENT);
      expect(recorded[0]?.payload).toMatchObject({
        pipeline: pipelineName,
        command: COMMAND,
        payload: { tenantId, aggregateId: "eval-1" },
        delayMs: 30_000,
        deduplication: { id: "exec:eval-1", ttlMs: 360_000, shouldSurviveDispatch: true },
      });
    });
  });

  describe("when the next process drains the hand-off outbox", () => {
    /** @scenario "A recorded command is staged again by the next process, once" */
    it("stages the command once, with its dedup id and the rest of its delay", async () => {
      const handoffStore = InMemoryProcessStore.createForTesting();
      const closed = sharedQueue();
      closed.send.mockRejectedValue(drainFinished());
      const refusedAt = Date.now();
      await processWith({ queue: closed, handoffStore }).sender.send(
        { tenantId, aggregateId: "eval-2" },
        { delay: 30_000, deduplication: dedup },
      );

      const open = sharedQueue();
      const next = processWith({ queue: open, handoffStore });
      await next.drain(refusedAt + 10_000);
      await next.drain(refusedAt + 20_000);

      expect(open.send).toHaveBeenCalledTimes(1);
      const [envelope, options] = open.send.mock.calls[0] as [
        Record<string, unknown>,
        { delay?: number; deduplication?: { makeId: (p: unknown) => string } },
      ];
      expect(envelope).toMatchObject({ tenantId, aggregateId: "eval-2" });
      expect(options.delay).toBeGreaterThan(0);
      expect(options.delay).toBeLessThanOrEqual(30_000);
      expect(options.deduplication?.makeId(envelope)).toContain("exec:eval-2");
    });
  });

  describe("when the refused send was exempt from its tenant's backlog bound", () => {
    /** @scenario "A recorded command that was exempt from the backlog bound is staged again exempt" */
    it("records the exemption and stages the command again with it", async () => {
      const handoffStore = InMemoryProcessStore.createForTesting();
      const closed = sharedQueue();
      closed.send.mockRejectedValue(drainFinished());
      const refusedAt = Date.now();
      const { sender } = processWith({ queue: closed, handoffStore });
      await sender.send({ tenantId, aggregateId: "owed-1" }, { exemptFromBacklogBound: true });
      await sender.send({ tenantId, aggregateId: "bounded-1" });

      const recorded = await rows(handoffStore);
      expect(recorded.map(({ payload }) => payload)).toMatchObject([
        { payload: { aggregateId: "owed-1" }, exemptFromBacklogBound: true },
        { payload: { aggregateId: "bounded-1" } },
      ]);
      expect(recorded[1]?.payload).not.toHaveProperty("exemptFromBacklogBound");

      const open = sharedQueue();
      await processWith({ queue: open, handoffStore }).drain(refusedAt + 10_000);

      const exemptions = new Map(
        (
          open.send.mock.calls as [Record<string, unknown>, { exemptFromBacklogBound?: boolean }][]
        ).map(([envelope, options]) => [envelope.aggregateId, options.exemptFromBacklogBound]),
      );
      expect(exemptions).toEqual(
        new Map([
          ["owed-1", true],
          ["bounded-1", undefined],
        ]),
      );
    });
  });

  describe("when the tenant's queue backlog is full", () => {
    /** @scenario "A command refused over its tenant's backlog bound is kept in the outbox until it stages" */
    it("records the command, keeps the row however long the backlog stays full, then stages it once", async () => {
      const handoffStore = InMemoryProcessStore.createForTesting();
      const full = sharedQueue();
      full.send.mockRejectedValue(backlogFull());
      const refusedAt = Date.now();
      const first = processWith({ queue: full, handoffStore });

      await expect(
        first.sender.send({ tenantId, aggregateId: "eval-backlog" }),
      ).resolves.toBeUndefined();
      expect(await rows(handoffStore)).toHaveLength(1);

      // More refusals than the outbox's ten delivery attempts: a wait on capacity spends none.
      const looks = 15;
      for (let look = 1; look <= looks; look++) await first.drain(refusedAt + look * 61_000);
      expect(full.send.mock.calls.length).toBeGreaterThan(10);
      const [stillWaiting] = await rows(handoffStore);
      expect(stillWaiting).toMatchObject({ status: "pending", attempts: 0 });

      const open = sharedQueue();
      const next = processWith({ queue: open, handoffStore });
      await next.drain(refusedAt + (looks + 1) * 61_000);
      expect(open.send).toHaveBeenCalledTimes(1);
      expect(open.send.mock.calls[0]?.[0]).toMatchObject({ tenantId, aggregateId: "eval-backlog" });
    });

    /** @scenario "A command refused over its tenant's backlog bound is kept in the outbox until it stages" */
    it("records each command sent one by one that the backlog refused, and answers it as staged", async () => {
      const queue = sharedQueue();
      queue.send.mockImplementation(async (envelope: Record<string, unknown>) => {
        if (envelope.aggregateId === "eval-noisy") throw backlogFull();
      });
      const handoffStore = InMemoryProcessStore.createForTesting();
      const { sender } = processWith({ queue, handoffStore });
      if (!sender.sendEach) throw new Error("command sender has no sendEach");

      const results = await sender.sendEach([
        { tenantId, aggregateId: "eval-quiet" },
        { tenantId, aggregateId: "eval-noisy" },
      ]);

      expect(results).toEqual([{ status: "staged" }, { status: "staged" }]);
      expect((await rows(handoffStore)).map((row) => row.payload)).toEqual([
        expect.objectContaining({ payload: { tenantId, aggregateId: "eval-noisy" } }),
      ]);
    });
  });

  describe("when a worker from before command hand-offs drains the outbox", () => {
    /** @scenario "A worker without command hand-offs leaves recorded commands alone" */
    it("leaves the row for a worker that can stage it", async () => {
      const handoffStore = InMemoryProcessStore.createForTesting();
      const closed = sharedQueue();
      closed.send.mockRejectedValue(drainFinished());
      const refusedAt = Date.now();
      await processWith({ queue: closed, handoffStore }).sender.send({
        tenantId,
        aggregateId: "eval-old-worker",
      });

      const open = sharedQueue();
      const next = processWith({ queue: open, handoffStore });
      await next.drainLaneOnly(refusedAt + 1_000);
      const [row] = await rows(handoffStore);
      expect(row).toMatchObject({ status: "pending", attempts: 0 });
      expect(open.send).not.toHaveBeenCalled();

      await next.drain(refusedAt + 2_000);
      expect(open.send).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a batch is refused", () => {
    /** @scenario "A batch of commands refused after the drain is recorded whole" */
    it("records one row per command of the batch", async () => {
      const queue = sharedQueue();
      queue.sendBatch.mockRejectedValue(drainFinished());
      const handoffStore = InMemoryProcessStore.createForTesting();
      const { sender } = processWith({ queue, handoffStore });

      await sender.sendBatch([
        { tenantId, aggregateId: "eval-a" },
        { tenantId, aggregateId: "eval-b" },
      ]);

      expect(await rows(handoffStore)).toHaveLength(2);
    });
  });

  describe("when a refused batch is recorded and re-sent", () => {
    /** @scenario "A refused batch of commands is counted once per command" */
    it("counts each command, recorded and redriven alike", async () => {
      const meter = createRecordingMeterProvider();
      meter.install();
      try {
        const queue = sharedQueue();
        queue.sendBatch.mockRejectedValue(drainFinished());
        const { sender, drain } = processWith({
          queue,
          handoffStore: InMemoryProcessStore.createForTesting(),
        });
        await sender.sendBatch([
          { tenantId, aggregateId: "a" },
          { tenantId, aggregateId: "b" },
        ]);
        await drain(Date.now() + 1_000);

        const lane = { lane_kind: "command", lane_name: COMMAND };
        expect(meter.valueOf("es_handoff_total", { ...lane, outcome: "recorded" })).toBe(2);
        expect(meter.valueOf("es_handoff_total", { ...lane, outcome: "redriven" })).toBe(2);
      } finally {
        meter.uninstall();
      }
    });
  });

  describe("when commands sent one by one are refused", () => {
    /** @scenario "Commands sent one by one after the drain are each recorded" */
    it("records each refused command and answers it as staged", async () => {
      const queue = sharedQueue();
      queue.send.mockImplementation(async (envelope: Record<string, unknown>) => {
        if (envelope.aggregateId === "eval-late") throw drainFinished();
      });
      const handoffStore = InMemoryProcessStore.createForTesting();
      const { sender } = processWith({ queue, handoffStore });
      if (!sender.sendEach) throw new Error("command sender has no sendEach");

      const results = await sender.sendEach([
        { tenantId, aggregateId: "eval-early" },
        { tenantId, aggregateId: "eval-late" },
      ]);

      expect(results).toEqual([{ status: "staged" }, { status: "staged" }]);
      const recorded = await rows(handoffStore);
      expect(recorded.map((row) => row.payload)).toEqual([
        expect.objectContaining({ payload: { tenantId, aggregateId: "eval-late" } }),
      ]);
    });
  });

  describe("when the queue refuses for another reason", () => {
    /** @scenario "A command refused for any other reason still fails the send" */
    it("fails the send and writes no row", async () => {
      const queue = sharedQueue();
      queue.send.mockRejectedValue(new Error("redis is down"));
      const handoffStore = InMemoryProcessStore.createForTesting();
      const { sender } = processWith({ queue, handoffStore });

      await expect(sender.send({ tenantId, aggregateId: "eval-3" })).rejects.toThrow(
        "redis is down",
      );
      expect(await rows(handoffStore)).toHaveLength(0);
    });
  });

  describe("when the outbox cannot record the refusal", () => {
    /** @scenario "A command the outbox cannot record still fails the send" */
    it("fails the send with the drain refusal", async () => {
      const queue = sharedQueue();
      queue.send.mockRejectedValue(drainFinished());
      const handoffStore = InMemoryProcessStore.createForTesting();
      vi.spyOn(handoffStore, "appendIntents").mockRejectedValue(new Error("postgres closed"));
      const { sender } = processWith({ queue, handoffStore });

      await expect(sender.send({ tenantId, aggregateId: "eval-4" })).rejects.toMatchObject({
        name: "QueueStagingClosedError",
      });
    });
  });

  describe("when the command's lane delays every send by default", () => {
    /** A send naming no delay, refused on a 30 s lane, then re-sent `elapsedMs` later. */
    async function refuseThenResend({ elapsedMs }: { elapsedMs: number }) {
      const handoffStore = InMemoryProcessStore.createForTesting();
      const closed = sharedQueue();
      closed.send.mockRejectedValue(drainFinished());
      const refusedAt = Date.now();
      vi.useFakeTimers({ now: refusedAt, toFake: ["Date"] });
      try {
        await processWith({ queue: closed, handoffStore, laneDelayMs: 30_000 }).sender.send({
          tenantId,
          aggregateId: "eval-5",
        });
        const recorded = await rows(handoffStore);
        const open = sharedQueue();
        vi.setSystemTime(refusedAt + elapsedMs);
        await processWith({ queue: open, handoffStore, laneDelayMs: 30_000 }).drain(
          refusedAt + elapsedMs,
        );
        const delays = open.send.mock.calls.map(
          (call) => (call[1] as { delay?: number } | undefined)?.delay,
        );
        return { refusedAt, recorded, delays };
      } finally {
        vi.useRealTimers();
      }
    }

    /** @scenario "A refused command keeps only what is left of its lane's default delay" */
    it("records the lane delay and re-sends only the rest of it", async () => {
      const { refusedAt, recorded, delays } = await refuseThenResend({ elapsedMs: 10_000 });

      expect(recorded[0]?.payload).toMatchObject({ delayMs: 30_000, refusedAt });
      expect(delays).toEqual([20_000]);
    });

    it("re-sends with no delay once the delay has run out in the outbox", async () => {
      const { delays } = await refuseThenResend({ elapsedMs: 45_000 });

      expect(delays).toEqual([0]);
    });
  });

  describe("when the same command without deduplication is refused twice", () => {
    /** @scenario "Identical commands without deduplication each keep their own row" */
    it("records a row for each send", async () => {
      const queue = sharedQueue();
      queue.send.mockRejectedValue(drainFinished());
      const handoffStore = InMemoryProcessStore.createForTesting();
      const { sender } = processWith({ queue, handoffStore });

      await sender.send({ tenantId, aggregateId: "eval-6" });
      await sender.send({ tenantId, aggregateId: "eval-6" });

      expect(await rows(handoffStore)).toHaveLength(2);
    });
  });
});
