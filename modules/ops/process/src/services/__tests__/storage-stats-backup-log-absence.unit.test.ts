/**
 * Backup collection is opt-out, so every install checks it - even those
 * without a backup_log table. Don't warn repeatedly for this expected
 * absence. Spec: specs/ops/clickhouse-backup-metrics.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { MemoryOpsStore } from "../../repositories/memory/memory.ops.store.ts";
import { MemoryStorageFootprintRepository } from "../../repositories/memory/memory.storage-footprint.repository.ts";
import { MemoryStorageStatsReadingsRepository } from "../../repositories/memory/memory.storage-stats-readings.repository.ts";
import { StorageStatsCollectionService } from "../storage-stats-collection.service.ts";

const INFO = 30;
const WARN = 40;

/** ClickHouse's own refusal when the table the first backup would create is not there. */
function unknownTable(): Error & { code: string; type: string } {
  return Object.assign(new Error("Table system.backup_log does not exist. (UNKNOWN_TABLE)"), {
    code: "60",
    type: "UNKNOWN_TABLE",
  });
}

function endpointRefusingBackupLog(failure: () => Error): MemoryStorageFootprintRepository {
  const storage = MemoryStorageFootprintRepository.create();
  storage.refusals.backups = failure;
  return storage;
}

function collectorOver(storage: MemoryStorageFootprintRepository, clusterName?: string) {
  const { logger, lines } = createTestLogger();
  const collector = StorageStatsCollectionService.create({
    resolveInstances: async () => [{ target: "shared", storage }],
    readings: MemoryStorageStatsReadingsRepository.create({ store: MemoryOpsStore.create() }),
    collectBackups: true,
    clusterName,
    logger,
  });
  return { collector, lines };
}

describe("given a ClickHouse that has never taken a backup", () => {
  describe("when the collector ticks repeatedly", () => {
    /** @scenario "an instance with no backup log names the absence once at info" */
    it("names the absent table once at info and never warns", async () => {
      const { collector, lines } = collectorOver(endpointRefusingBackupLog(unknownTable));

      await collector.collect();
      await collector.collect();
      await collector.collect();

      const info = lines.filter((line) => line.level === INFO);
      expect(lines.filter((line) => line.level === WARN)).toEqual([]);
      expect(info).toHaveLength(1);
      expect(info[0]?.msg).toContain("system.backup_log");
    });
  });
});

describe("given a managed server with no backup log beside a shared server that has one", () => {
  describe("when the collector ticks repeatedly", () => {
    /** @scenario "A managed server without a backup log leaves the shared server's backup state alone" */
    it("names the absence once and never says the shared server's backups recovered", async () => {
      const { logger, lines } = createTestLogger();
      const collector = StorageStatsCollectionService.create({
        resolveInstances: async () => [
          { target: "private:org_1", storage: endpointRefusingBackupLog(unknownTable) },
          { target: "shared", storage: MemoryStorageFootprintRepository.create() },
        ],
        readings: MemoryStorageStatsReadingsRepository.create({ store: MemoryOpsStore.create() }),
        collectBackups: true,
        logger,
      });

      await collector.collect();
      await collector.collect();

      expect(lines.filter((line) => line.level === WARN)).toEqual([]);
      const info = lines.filter((line) => line.level === INFO);
      expect(info).toHaveLength(1);
      expect(info[0]?.msg).toContain("system.backup_log");
    });
  });
});

describe("given a backup log that fails for any other reason", () => {
  describe("when the collector ticks repeatedly", () => {
    /** @scenario "transient backup-log failure warns once until recovery" */
    it("still warns once for the failure streak", async () => {
      const { collector, lines } = collectorOver(
        endpointRefusingBackupLog(() => new Error("connection refused")),
      );

      await collector.collect();
      await collector.collect();

      expect(lines.filter((line) => line.level === WARN)).toHaveLength(1);
    });
  });
});

describe("given a CLICKHOUSE_CLUSTER that is not a plain identifier", () => {
  /** @scenario "A cluster name that is not a plain identifier reads the local node" */
  it("warns once that backup history is read from one node", () => {
    const { lines } = collectorOver(MemoryStorageFootprintRepository.create(), "x'); --");

    const warnings = lines.filter((line) => line.level === WARN);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("CLICKHOUSE_CLUSTER");
  });

  it("stays quiet for a plain cluster name", () => {
    const { lines } = collectorOver(MemoryStorageFootprintRepository.create(), "default");

    expect(lines.filter((line) => line.level === WARN)).toEqual([]);
  });
});
