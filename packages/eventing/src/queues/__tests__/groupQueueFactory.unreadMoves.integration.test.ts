/**
 * Jobs that write to ClickHouse while Postgres cannot say which organizations move, on a real
 * queue. Needs Redis at LANGWATCH_TEST_REDIS_URL, else REDIS_URL, else localhost:6379.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { ClickHouseWritesHeldError, OrganizationMoves } from "@langwatch/clickhouse-client";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { createEventingGroupQueueFactory } from "../groupQueueFactory.ts";

const PLACEMENT = "placement_free1";
const OPEN = {
  organizationId: PLACEMENT,
  number: 1,
  phase: "open",
  writeDatabase: null,
  writeRole: null,
  recordedLabel: null,
  members: [],
} as const;
const LONGER_THAN_TRUSTED_MS = 6 * 60_000;
/** Jobs of ten organizations, so each group takes its turn at its own time. */
const JOBS = Array.from({ length: 10 }, (_, index) => `org_${index}`);

describe("given a worker with a route to a placement", () => {
  let redis: Redis;

  beforeAll(() => {
    redis = new IORedis(
      process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
      { maxRetriesPerRequest: 0 },
    );
  });

  afterAll(async () => {
    await redis.quit();
  });

  describe("when Postgres does not answer for longer than the last record is trusted", () => {
    /** @scenario "Queued writes outlast Postgres and are stored once it answers" */
    it("keeps every job in the queue, and stores each once when Postgres answers", async () => {
      let clock = 0;
      const moves = OrganizationMoves.create({
        staged: [],
        placements: [PLACEMENT],
        routes: new Map(),
        whileHeld: "refuse",
        monotonicNow: () => clock,
      });
      moves.follow({ states: [OPEN] });
      const stored: string[] = [];
      const refused: string[] = [];
      const name = `test/equnread/${crypto.randomUUID().slice(0, 8)}`;
      const queue = createEventingGroupQueueFactory({ dependencies: { redis } })({
        name,
        groupKey: ({ organization }) => String(organization),
        process: async ({ organization, run }) => {
          const id = String(organization);
          await moves
            .write({
              request: { table: "notes", rows: [{ TenantId: id }], tenantId: id },
              organizationOf: async (tenantId) => tenantId,
              run: async () => void stored.push(`${id} ${String(run)}`),
            })
            .catch((error: unknown) => {
              if (error instanceof ClickHouseWritesHeldError) refused.push(id);
              throw error;
            });
        },
      });
      onTestFinished(async () => {
        await queue.close();
        const keys = await redis.keys(`{${name}}*`);
        if (keys.length > 0) await redis.del(...keys);
      });
      const sendAll = (run: string) =>
        queue.sendBatch(JOBS.map((organization) => ({ organization, run })));
      queue.start?.();
      await queue.waitUntilReady();

      clock += 4 * 60_000;
      await sendAll("early");
      await vi.waitFor(() => expect(stored).toHaveLength(JOBS.length), { timeout: 10_000 });
      clock += LONGER_THAN_TRUSTED_MS;
      await sendAll("late");
      // Each job was taken at least three times and refused each time.
      const timesRefused = () => JOBS.map((id) => refused.filter((each) => each === id).length);
      await vi.waitFor(() => expect(Math.min(...timesRefused())).toBeGreaterThanOrEqual(3), {
        timeout: 30_000,
      });
      const whileAway = [...stored];
      moves.follow({ states: [OPEN] });
      await vi.waitFor(() => expect(stored).toHaveLength(2 * JOBS.length), { timeout: 15_000 });

      expect(whileAway.toSorted()).toEqual(JOBS.map((id) => `${id} early`));
      expect(stored.slice(JOBS.length).toSorted()).toEqual(JOBS.map((id) => `${id} late`));
    }, 60_000);
  });
});
