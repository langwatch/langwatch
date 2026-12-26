/**
 * A command sent as owed work reaches the shared queue marked, so its tenant's backlog bound never
 * refuses it. Spec: packages/group-queue/specs/tenant-backlog-bound.feature
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Command, CommandHandler } from "../../../commands/command.ts";
import { defineCommandSchema } from "../../../commands/commandSchema.ts";
import { sealCommandClass } from "../../../commands/sealedCommand.ts";
import type { CommandType } from "../../../domain/commandType.ts";
import type { Event } from "../../../domain/types.ts";
import type { EventSourcedQueueProcessor, QueueSendResult } from "../../../queues/index.ts";
import { createTestAggregateType, parseTestEvent } from "../../__tests__/testHelpers.ts";
import { type JobRegistryEntry, QueueManager } from "../queueManager.ts";

const payloadSchema = z.object({ tenantId: z.string(), aggregateId: z.string() });
type Payload = z.infer<typeof payloadSchema>;
type SharedQueue = EventSourcedQueueProcessor<Record<string, unknown>>;

class RecordCharge implements CommandHandler<Command<Payload>, Event> {
  static readonly schema = defineCommandSchema("test.command.charge" as CommandType, payloadSchema);

  static getAggregateId(payload: Payload): string {
    return payload.aggregateId;
  }

  async handle(): Promise<Event[]> {
    return [];
  }
}

function chargeCommand() {
  const send = vi.fn<SharedQueue["send"]>(async () => undefined);
  const sendBatch = vi.fn<SharedQueue["sendBatch"]>(async () => undefined);
  const sendEach = vi.fn<NonNullable<SharedQueue["sendEach"]>>(async (payloads) =>
    payloads.map((): QueueSendResult => ({ status: "staged" })),
  );
  const manager = new QueueManager({
    parseEvent: parseTestEvent,
    aggregateType: createTestAggregateType(),
    pipelineName: "test-pipeline",
    globalQueue: {
      send,
      sendBatch,
      sendEach,
      close: async () => undefined,
      waitUntilReady: async () => undefined,
    },
    globalJobRegistry: new Map<string, JobRegistryEntry>(),
  });
  manager.initializeCommandQueues(
    [sealCommandClass({ name: "charge", handlerClass: RecordCharge })],
    vi.fn(),
    "test-pipeline",
  );
  const command = manager.getCommandQueue("charge");
  if (!command?.sendEach) throw new Error("the command facade has no sendEach");
  return { command, commandSendEach: command.sendEach, send, sendBatch, sendEach };
}

const charge = { tenantId: "org-1", aggregateId: "org-1" };

describe("QueueManager command facade", () => {
  describe("when a caller marks a command as owed work", () => {
    /** @scenario "A command sent as owed work is never refused" */
    it("hands the mark to the shared queue by send, sendBatch and sendEach", async () => {
      const { command, commandSendEach, send, sendBatch, sendEach } = chargeCommand();
      const owed = { exemptFromBacklogBound: true };

      await command.send(charge, owed);
      await command.sendBatch([charge], owed);
      await commandSendEach([charge], owed);

      for (const forwarded of [send, sendBatch, sendEach]) {
        expect(forwarded.mock.calls[0]?.[1]).toMatchObject(owed);
      }
    });

    it("keeps the mark beside a dedup id computed over the caller's payload", async () => {
      const { command, send } = chargeCommand();

      await command.send(charge, {
        exemptFromBacklogBound: true,
        deduplication: { makeId: (payload) => `charge:${String(payload.aggregateId)}` },
      });

      const [envelope, options] = send.mock.calls[0] ?? [];
      expect(options?.exemptFromBacklogBound).toBe(true);
      expect(options?.deduplication?.makeId(envelope!)).toBe(
        "test-pipeline/command/charge/charge:org-1",
      );
    });
  });

  describe("when a caller marks nothing", () => {
    it("leaves the send bounded", async () => {
      const { command, send } = chargeCommand();

      await command.send(charge, { delay: 5 });

      expect(send.mock.calls[0]?.[1]).toMatchObject({ delay: 5 });
      expect(send.mock.calls[0]?.[1]?.exemptFromBacklogBound).toBeUndefined();
    });
  });
});
