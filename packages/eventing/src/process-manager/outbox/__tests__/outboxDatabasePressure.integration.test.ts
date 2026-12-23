/**
 * Two outboxes sharing one database pressure gate, over real Postgres leasing.
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
  PrismaQueryGuard,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nanoid } from "nanoid";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaProcessStore } from "../../../server/adapters/postgres/prisma-process-store.ts";
import type { NewOutboxMessage, ProcessCommit } from "../../stores/processStore.types.ts";
import { DatabasePressureGate } from "../databasePressureGate.ts";
import { OutboxDispatcherService } from "../outboxDispatcherService.ts";
import { ProcessOutboxWorker } from "../processOutboxWorker.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PROJECT = "project-1";
const PER_OUTBOX = 16;
const DISPATCHER_CONCURRENCY = 8;

let prisma: PrismaClient;
let store: PrismaProcessStore;
let processNames: string[];

function commit(processName: string): ProcessCommit<{ seeded: true }> {
  const messages: NewOutboxMessage[] = Array.from({ length: PER_OUTBOX }, (_, index) => ({
    messageKey: `pressure-${String(index).padStart(3, "0")}`,
    intentType: "test.persist",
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
    messages,
    now: Date.now(),
  };
}

describe.skipIf(!databaseUrl)("outboxes under a database pressure gate", () => {
  beforeAll(() => {
    if (connection === null) throw new Error("DATABASE_URL is required");
    prisma = connection.client;
    store = PrismaProcessStore.create({ database: prisma });
  });

  beforeEach(() => {
    processNames = [`pressure-a-${nanoid(8)}`, `pressure-b-${nanoid(8)}`];
  });

  afterEach(async () => {
    for (const processName of processNames) {
      await cleanupTestRows(prisma, [
        ["processManagerOutbox", { processName, projectId: PROJECT }],
        ["processManagerInbox", { processName, projectId: PROJECT }],
        ["processManagerInstance", { processName, projectId: PROJECT }],
      ]);
    }
  });

  describe("when the probe slows as soon as two handlers run at once", () => {
    /** @scenario "Background work drops while the database is slow and no message is lost" */
    it("keeps the handlers running at once low and delivers every message on its first attempt", async () => {
      for (const processName of processNames) {
        expect((await store.commit(commit(processName))).outcome).toBe("committed");
      }
      const { logger } = createTestLogger();
      let running = 0;
      let mostRunning = 0;
      const attempts: number[] = [];
      const gate = new DatabasePressureGate({
        // The real round trip, then the wait a loaded database would add to it.
        probe: async () => {
          await store.probe();
          await sleep(running >= 2 ? 60 : 0);
        },
        mode: "enforce",
        logger,
      });
      const workers = processNames.map((processName) => {
        const dispatcher = new OutboxDispatcherService({
          store,
          processNames: [processName],
          concurrency: DISPATCHER_CONCURRENCY,
          admission: gate,
          handlers: {
            "test.persist": async ({ message }) => {
              running += 1;
              mostRunning = Math.max(mostRunning, running);
              attempts.push(message.attempt);
              await sleep(60);
              running -= 1;
            },
          },
        });
        return new ProcessOutboxWorker({
          dispatcher,
          logger,
          name: processName,
          batchSize: DISPATCHER_CONCURRENCY,
          intervalMs: 20,
          admission: gate,
        });
      });

      for (const worker of workers) worker.start();
      const deadline = Date.now() + 45_000;
      while (attempts.length < PER_OUTBOX * 2 && Date.now() < deadline) await sleep(50);
      for (const worker of workers) await worker.stop();

      const rows = await prisma.processManagerOutbox.findMany({
        where: { processName: { in: processNames }, projectId: PROJECT },
        select: { status: true, attempts: true },
      });
      expect(rows).toHaveLength(PER_OUTBOX * 2);
      expect(rows.every((row) => row.status === "dispatched" && row.attempts === 1)).toBe(true);
      expect(attempts.every((attempt) => attempt === 1)).toBe(true);
      // Ungated, two outboxes of concurrency eight run sixteen at once.
      expect(mostRunning).toBeLessThanOrEqual(4);
    });
  });
});
