/**
 * @vitest-environment node
 * A raise sent while rewrites are held waits on the worker's own queue: the real Group Queue over
 * the Redis LANGWATCH_TEST_REDIS_URL names, with stored rows in memory.
 * @see modules/data-retention/specs/retention-rewrite-hold.feature
 */
import {
  createEventingGroupQueueFactory,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagState } from "@langwatch/feature-flag-contract";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createDataRetentionTestApp,
  createDataRetentionTestFlags,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { RETENTION_EXTENSION_AGGREGATE_TYPE } from "../retention-extension.events.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const { projectId } = retentionTestGraph;
const organizationId = retentionTestGraph.organizationId ?? "";
const organization = { scopeType: "ORGANIZATION" as const, scopeId: organizationId };
const job = { job_name: "applyRetentionExtension" };

describe.skipIf(!redisUrl)("a raise sent while stored retention rewrites are held", () => {
  let redis: Redis;
  let eventing: EventSourcing;
  let app: ReturnType<typeof createDataRetentionTestApp>;
  const hold: { state: FeatureFlagState } = { state: "on" };
  const retroactive = MemoryRetroactiveRetentionRepository.create();
  const queueName = `test/retention-hold/${crypto.randomUUID().slice(0, 8)}`;
  const groupId = `${projectId}/command/applyRetentionExtension/${RETENTION_EXTENSION_AGGREGATE_TYPE}:${projectId}`;
  const keyPrefix = `{${queueName}}:gq:`;
  const meter = createRecordingMeterProvider();

  const saveTraces = (retentionDays: number) =>
    app.setForScope({
      organizationId,
      scope: organization,
      category: "traces",
      retentionDays,
    });

  beforeAll(async () => {
    meter.install();
    redis = new IORedis(redisUrl ?? "", { maxRetriesPerRequest: 0 });
    app = createDataRetentionTestApp({
      repositories: {
        ...MemoryDataRetentionRepositories.create(),
        retroactive,
        directory: MemoryRetentionDirectory.create(),
        projectScopes: createDataRetentionTestProjectScopes(),
      },
      dependencies: { featureFlags: createDataRetentionTestFlags(hold) },
    });
    eventing = new EventSourcing({
      eventStore: EventStoreMemory.createForTesting(),
      processStore: InMemoryProcessStore.createForTesting(),
      queueName,
      queueFactory: createEventingGroupQueueFactory({
        dependencies: { redis },
        listedConsumer: true,
      }),
    });
    const extension = eventing.register(
      app.retentionExtensionPipeline({ heldWaitMs: () => 1_000 }),
    );
    app.connectRetentionExtensionCommands(extension.commands);
    eventing.startConsumers();
    await eventing.globalQueue?.waitUntilReady();

    await saveTraces(91);
    await extension.commands.applyRetentionExtension.send({
      tenantId: projectId,
      organizationId,
      projectId,
      extensionId: "extension-1",
      category: "traces",
      mode: "raise",
      occurredAt: Date.now(),
    });
  }, 60_000);

  afterAll(async () => {
    meter.uninstall();
    await eventing?.close().catch(() => {});
    const keys = (await redis?.keys(`{${queueName}}*`)) ?? [];
    if (keys.length > 0) await redis.del(...keys);
    await redis?.quit();
  });

  /** @scenario "A held raise runs once the hold is lifted" */
  it("waits on its first attempt, then applies once on the period in force then", async () => {
    await vi.waitFor(
      () => expect(meter.valueOf("gq_jobs_waited_total", job)).toBeGreaterThanOrEqual(2),
      { timeout: 30_000, interval: 250 },
    );
    expect(retroactive.raises).toHaveLength(0);
    expect(meter.valueOf("gq_jobs_retried_total", job)).toBe(0);
    expect(await redis.get(`${keyPrefix}group:${groupId}:attempt`)).toBeNull();
    expect(await redis.exists(`${keyPrefix}group:${groupId}:failstreak`)).toBe(0);
    expect(await redis.sismember(`${keyPrefix}blocked`, groupId)).toBe(0);

    await saveTraces(182);
    hold.state = "off";

    await vi.waitFor(() => expect(retroactive.raises).toHaveLength(1), {
      timeout: 30_000,
      interval: 250,
    });
    // Longer than one more wait: nothing raises it a second time.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(retroactive.raises).toEqual([
      expect.objectContaining({ projectId, retentionDays: 182 }),
    ]);
  }, 90_000);
});
