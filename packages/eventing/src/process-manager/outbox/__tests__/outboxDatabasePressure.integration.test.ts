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
  PrismaShutdownService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nanoid } from "nanoid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
const PER_OUTBOX = 120;
const DISPATCHER_CONCURRENCY = 8;
const HANDLER_MS = 100;
/** What the quiet baseline grows the bound to before any work runs. */
const CALM_LIMIT = 8;
const SLOW_PROBE_MS = 200;

let prisma: PrismaClient;
let store: PrismaProcessStore;
let processNames: string[];
let workers: ProcessOutboxWorker[] = [];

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

afterAll(async () => {
  if (connection) await PrismaShutdownService.create().shutdown(connection);
});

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
    for (const worker of workers) await worker.stop();
    workers = [];
    for (const processName of processNames) {
      await cleanupTestRows(prisma, [
        ["processManagerOutbox", { processName, projectId: PROJECT }],
        ["processManagerInbox", { processName, projectId: PROJECT }],
        ["processManagerInstance", { processName, projectId: PROJECT }],
      ]);
    }
  });

  describe("when the probe turns slow while a backlog drains", () => {
    /** @scenario "Background work drops while the database is slow and no message is lost" */
    it("runs fewer handlers at once, then delivers every message on its first attempt", async () => {
      for (const processName of processNames) {
        expect((await store.commit(commit(processName))).outcome).toBe("committed");
      }
      const { logger } = createTestLogger();
      let slow = false;
      let skippedMs = 0;
      const gate = new DatabasePressureGate({
        // The real round trip, then the wait a loaded database would add to it.
        probe: async () => {
          await store.probe();
          if (slow) await sleep(SLOW_PROBE_MS);
        },
        mode: "enforce",
        logger,
        floorMs: SLOW_PROBE_MS / 10,
        now: () => performance.now() + skippedMs,
      });
      // The quiet baseline: readings with nothing running, their intervals skipped.
      for (let reading = 0; reading < 40 && gate.snapshot().limit < CALM_LIMIT; reading += 1) {
        await gate.leaseBudget({ batchSize: 1 });
        skippedMs += 1_000;
      }
      expect(gate.snapshot().limit).toBe(CALM_LIMIT);

      let running = 0;
      let mostRunning = 0;
      const attempts: number[] = [];
      workers = processNames.map((processName) => {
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
              await sleep(HANDLER_MS);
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
      await vi.waitFor(() => expect(mostRunning).toBeGreaterThanOrEqual(CALM_LIMIT - 1), {
        timeout: 10_000,
        interval: 5,
      });
      slow = true;
      await vi.waitFor(() => expect(gate.snapshot().limit).toBeLessThanOrEqual(2), {
        timeout: 15_000,
        interval: 5,
      });
      // The handlers the calm bound started finish first; then only the new bound's run.
      await sleep(HANDLER_MS * 2);
      mostRunning = running;
      await sleep(HANDLER_MS * 3);
      expect(mostRunning).toBeLessThanOrEqual(2);
      expect(attempts.length).toBeLessThan(PER_OUTBOX * 2);

      slow = false;
      await vi.waitFor(() => expect(attempts).toHaveLength(PER_OUTBOX * 2), {
        timeout: 35_000,
        interval: 50,
      });
      for (const worker of workers) await worker.stop();

      const rows = await prisma.processManagerOutbox.findMany({
        where: { processName: { in: processNames }, projectId: PROJECT },
        select: { status: true, attempts: true },
      });
      expect(rows).toHaveLength(PER_OUTBOX * 2);
      expect(rows.every((row) => row.status === "dispatched" && row.attempts === 1)).toBe(true);
      expect(attempts.every((attempt) => attempt === 1)).toBe(true);
    });
  });
});
