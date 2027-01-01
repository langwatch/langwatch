import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import { describe, expect, it } from "vitest";

import {
  createDataRetentionTestProjectScopes,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { ClickHouseStorageMeterRepository } from "../../repositories/clickhouse/clickhouse.storage-meter.repository.ts";
import { MemoryDataRetentionRepository } from "../../repositories/memory/memory.data-retention.repository.ts";
import { MemoryPinnedTraceRepository } from "../../repositories/memory/memory.pinned-trace.repository.ts";
import { RedisDataRetentionCacheRepository } from "../../repositories/redis/redis.data-retention-cache.repository.ts";
import { RedisStorageMeterCacheRepository } from "../../repositories/redis/redis.storage-meter-cache.repository.ts";
import type {
  ClickHouseTarget,
  RetroactiveRetentionRepository,
} from "../../repositories/retroactive-retention.repository.ts";
import { STORAGE_METER_CACHE_TTL_MS } from "../../repositories/storage-meter-cache.repository.ts";
import { DataRetentionService } from "../data-retention.service.ts";
import { StorageMeterService } from "../storage-meter.service.ts";

const PROJECT = retentionTestGraph.projectId;
const TRACE = "trace-1";

/**
 * The ClickHouse seam. Pinning is an annotation, so nothing on this repository
 * may be reached by a pin — which is what the test below asserts rather than
 * assumes.
 */
class RecordingRetroactive implements RetroactiveRetentionRepository {
  readonly calls: string[] = [];

  async triggerUpdate(): Promise<{ tables: string[] }> {
    this.calls.push("triggerUpdate");

    return { tables: [] };
  }

  async raiseRetention(): Promise<{ tables: string[] }> {
    this.calls.push("raiseRetention");

    return { tables: [] };
  }

  async countPastRetention(): Promise<number> {
    this.calls.push("countPastRetention");

    return 0;
  }

  async countUnfinishedRewrites(): Promise<number> {
    this.calls.push("countUnfinishedRewrites");
    return 0;
  }

  async findMutationProgress(): Promise<never[]> {
    this.calls.push("getMutationProgress");

    return [];
  }

  async killMutation(): Promise<void> {
    this.calls.push("killMutation");
  }

  async getProjectTarget(): Promise<ClickHouseTarget> {
    this.calls.push("getProjectTarget");
    return {};
  }

  keepForeverTargets(): readonly ClickHouseTarget[] {
    return [];
  }

  async findKeepForeverRewrites(): Promise<never[]> {
    return [];
  }

  async startKeepForeverRewrite(): Promise<void> {
    this.calls.push("startKeepForeverRewrite");
  }

  async findHeldIdIndexes(): Promise<string[]> {
    this.calls.push("findHeldIdIndexes");
    return [];
  }

  async findIdIndexTenantIds(): Promise<string[]> {
    this.calls.push("findIdIndexTenantIds");
    return [];
  }

  async raiseIdIndexRetention(): Promise<string[]> {
    this.calls.push("raiseIdIndexRetention");
    return [];
  }
}

/** No statement this suite issues ever reaches a server. */
const noopClickHouse = new ClickHouseQueryClient({
  tenantGuard: new TenantGuard(),
  driver: {
    execute: async () => ({ rows: [] }),
    insert: async () => {},
    command: async () => {},
  },
});

function createService(retroactive: RetroactiveRetentionRepository = new RecordingRetroactive()) {
  return DataRetentionService.create({
    policies: MemoryDataRetentionRepository.create(),
    pins: MemoryPinnedTraceRepository.create(),
    projectScopes: createDataRetentionTestProjectScopes(),
    defaultRetentionDays: 49,
    retroactive,
    cache: RedisDataRetentionCacheRepository.create({ redis: null, ttlMs: 1_000 }),
    storageMeter: StorageMeterService.create({
      meter: ClickHouseStorageMeterRepository.create({ clickhouse: noopClickHouse }),
      cache: RedisStorageMeterCacheRepository.create({ ttlMs: STORAGE_METER_CACHE_TTL_MS }),
    }),
  });
}

describe("DataRetentionService pin lifecycle", () => {
  describe("when a person pins a trace", () => {
    /** @scenario "Pinning a trace does not change retention" */
    it("records the pin and issues no ClickHouse retention command", async () => {
      const retroactive = new RecordingRetroactive();
      const service = createService(retroactive);

      await service.pin({ projectId: PROJECT, traceId: TRACE });

      await expect(service.isPinned({ projectId: PROJECT, traceId: TRACE })).resolves.toBe(true);
      expect(retroactive.calls).toEqual([]);
    });
  });

  describe("when an auto-shared trace is unshared", () => {
    /**
     * @scenario "Manual pins survive share removal"
     * @scenario Manual pin survives unsharing an auto-shared trace
     */
    it("keeps a manual pin when auto-unpin runs", async () => {
      const service = createService();

      await service.autoPin({ projectId: PROJECT, traceId: TRACE });
      await service.pin({ projectId: PROJECT, traceId: TRACE });
      await service.autoUnpin({ projectId: PROJECT, traceId: TRACE });

      await expect(service.isPinned({ projectId: PROJECT, traceId: TRACE })).resolves.toBe(true);
    });
  });
});
