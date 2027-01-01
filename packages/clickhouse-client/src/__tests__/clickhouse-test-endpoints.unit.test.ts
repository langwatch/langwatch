/**
 * Spec: specs/ops/group-queue-dispatcher-resilience.feature
 */
import { describe, expect, it, vi } from "vitest";

import {
  migrateTestClickHouseOnce,
  TEST_CLICKHOUSE_MAX_CONCURRENT_QUERIES,
  TEST_CLICKHOUSE_TUNING,
} from "../clickhouse-test-endpoints.ts";
import { FALLBACK_POOL_SIZE } from "../pool.ts";

describe("TEST_CLICKHOUSE_TUNING", () => {
  describe("given a live suite whose client sends its full statement bound", () => {
    it("leaves query slots free for the upgrade's own connection", () => {
      expect(TEST_CLICKHOUSE_TUNING.content).toContain(
        `<max_concurrent_queries>${TEST_CLICKHOUSE_MAX_CONCURRENT_QUERIES}</max_concurrent_queries>`,
      );
      expect(TEST_CLICKHOUSE_MAX_CONCURRENT_QUERIES).toBeGreaterThan(FALLBACK_POOL_SIZE);
    });
  });
});

describe("migrateTestClickHouseOnce", () => {
  describe("given the same ClickHouse URL is asked to migrate twice", () => {
    describe("when the second call is made", () => {
      /** @scenario ClickHouse migration guard prevents duplicate migrations per URL */
      it("does not migrate a second time for that URL", async () => {
        const url = `http://localhost:8123/test_guard_${crypto.randomUUID().slice(0, 8)}`;
        const migrate = vi.fn(() => Promise.resolve());
        const keepRows = vi.fn(() => Promise.resolve());

        await migrateTestClickHouseOnce({ url, migrate, keepRows });
        await migrateTestClickHouseOnce({ url, migrate, keepRows });

        expect(migrate).toHaveBeenCalledTimes(1);
        expect(keepRows).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("given a different ClickHouse URL", () => {
    describe("when it is asked to migrate", () => {
      it("migrates that URL on its own", async () => {
        const first = `http://localhost:8123/test_guard_${crypto.randomUUID().slice(0, 8)}`;
        const second = `http://localhost:8123/test_guard_${crypto.randomUUID().slice(0, 8)}`;
        const migrate = vi.fn(() => Promise.resolve());
        const keepRows = vi.fn(() => Promise.resolve());

        await migrateTestClickHouseOnce({ url: first, migrate, keepRows });
        await migrateTestClickHouseOnce({ url: second, migrate, keepRows });

        expect(migrate).toHaveBeenCalledTimes(2);
      });
    });
  });
});
