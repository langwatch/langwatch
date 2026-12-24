/** @integration */
import { randomUUID } from "node:crypto";

import { RedisConnectionService, type RedisConnection } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisScenarioBatchStopRepository } from "../repositories/redis/redis.scenario-batch-stop.repository.ts";

let connection: RedisConnection;

describe.skipIf(!process.env.REDIS_URL)("Redis Scenario batch stops", () => {
  beforeAll(() => {
    const connected = new RedisConnectionService().connect({
      url: process.env.REDIS_URL,
      clusterEndpoints: process.env.REDIS_CLUSTER_ENDPOINTS,
      dbIndex: process.env.REDIS_DB_INDEX,
    });
    if (!connected) {
      throw new Error("Scenario batch stop integration tests require Redis");
    }
    connection = connected;
  });

  afterAll(() => {
    connection?.disconnect();
  });

  /** @scenario "A run delivered just as its suite run is stopped is refused, not started" */
  it("answers stopped for the batch it marked, and only that batch of that project", async () => {
    const stops = RedisScenarioBatchStopRepository.create(connection);
    const projectId = `project-${randomUUID()}`;
    const batchRunId = `batch-${randomUUID()}`;

    await stops.markStopped({ projectId, batchRunId });

    expect(await stops.isStopped({ projectId, batchRunId })).toBe(true);
    expect(await stops.isStopped({ projectId, batchRunId: `batch-${randomUUID()}` })).toBe(false);
    expect(await stops.isStopped({ projectId: `project-${randomUUID()}`, batchRunId })).toBe(false);
  });

  it("lets the mark expire rather than keeping it for ever", async () => {
    const stops = RedisScenarioBatchStopRepository.create(connection);
    const projectId = `project-${randomUUID()}`;
    const batchRunId = `batch-${randomUUID()}`;

    await stops.markStopped({ projectId, batchRunId });

    const ttl = await connection.ttl(`scenario_batch_stopped:v1:${projectId}:${batchRunId}`);
    expect(ttl).toBeGreaterThan(0);
  });
});
