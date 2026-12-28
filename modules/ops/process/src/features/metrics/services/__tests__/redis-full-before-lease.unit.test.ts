/**
 * A full Redis refuses the write that claims the metrics lease, so its report cannot wait for one.
 * Spec: modules/ops/specs/redis-memory-full.feature
 */
import type * as observabilityModule from "@langwatch/observability";
import {
  createRecordingMeterProvider,
  type RecordingMeterProvider,
} from "@langwatch/observability/metrics/testing";
import type { OpsSnapshotService } from "@langwatch/ops-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryAnomalyRateTrackerRepository } from "../../../../repositories/memory/memory.anomaly-rate-tracker.repository.ts";
import { MemoryOpsStore } from "../../../../repositories/memory/memory.ops.store.ts";
import { RedisOpsMetricsRepository } from "../../../../repositories/redis/redis.ops-metrics.repository.ts";
import { OpsMetricsCollectorService } from "../ops-metrics-collector.service.ts";
import { OpsMetricsTestAdapter } from "./ops-metrics.fixture.ts";

const { error } = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error }),
}));

const CEILING_BYTES = 512 * 1024 * 1024;

const fullRedis = {
  info: vi.fn().mockResolvedValue(`used_memory:${CEILING_BYTES}\r\nmaxmemory:${CEILING_BYTES}\r\n`),
};

describe("a full Redis and the metrics lease", () => {
  let meters: RecordingMeterProvider;

  beforeEach(() => {
    error.mockClear();
    meters = createRecordingMeterProvider();
    meters.install();
  });

  afterEach(() => meters.uninstall());

  describe("given Redis at its ceiling refuses the lease write", () => {
    describe("when a pod runs its collection cycle", () => {
      /** @scenario "A full Redis is reported by a pod whose lease write it refuses" */
      it("reports the full Redis and scans nothing", async () => {
        const acquireOrRenewLease = vi
          .fn()
          .mockRejectedValue(new Error("OOM command not allowed when used memory > 'maxmemory'."));
        const ops = OpsMetricsTestAdapter.create();
        ops.setQueueNames(["trace_processing"]);
        const collector = OpsMetricsCollectorService.create({
          metrics: RedisOpsMetricsRepository.create({ redis: fullRedis as any }),
          ops,
          rateTracker: MemoryAnomalyRateTrackerRepository.create({
            store: MemoryOpsStore.create(),
          }),
          snapshots: createApiFixture<OpsSnapshotService>({ acquireOrRenewLease }),
          writerId: "refused",
        });

        await collector.discoverQueues();
        await collector.collect();

        expect(acquireOrRenewLease).toHaveBeenCalledOnce();
        expect(error).toHaveBeenCalledWith(
          expect.objectContaining({
            usedMemoryBytes: CEILING_BYTES,
            maxMemoryBytes: CEILING_BYTES,
          }),
          expect.stringContaining("Redis is at its memory ceiling"),
        );
        expect(meters.valuesOf("langwatch_redis_memory_used_ratio")).toEqual([1]);
        expect(ops.getScanCalls()).toBe(0);
      });
    });
  });
});
