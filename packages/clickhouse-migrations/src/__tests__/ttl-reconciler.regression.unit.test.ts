import { beforeEach, describe, expect, it, vi } from "vitest";

const clickhouseMocks = vi.hoisted(() => {
  const client = {
    query: vi.fn(),
    command: vi.fn(),
    close: vi.fn(),
  };
  return {
    client,
    createClient: vi.fn(() => client),
  };
});

vi.mock("@clickhouse/client", () => ({
  createClient: clickhouseMocks.createClient,
}));

import { reconcileTTL, TIERED_STORAGE_POLICY } from "../ttl.reconciler.ts";

const MANAGED_TABLES = ["stored_spans"] as const;

describe("reconcileTTL()", () => {
  let coldStorageEnabled: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    // These regressions cover the tiered-storage path (cold + retention TTL),
    // which only emits the cold MOVE clause when the operator has explicitly
    // enabled it. Force the flag on so the assertions about cold TTL still hit.
    coldStorageEnabled = true;
    clickhouseMocks.client.query.mockResolvedValue({
      json: async () => [
        {
          name: "stored_spans",
          storage_policy: TIERED_STORAGE_POLICY,
          engine_full:
            "MergeTree ORDER BY (TenantId) TTL toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold'",
        },
      ],
    });
    clickhouseMocks.client.command.mockResolvedValue(undefined);
    clickhouseMocks.client.close.mockResolvedValue(undefined);
  });

  describe("when a tiered table has current cold-storage TTL but no retention TTL", () => {
    /** @scenario Existing tiered tables receive missing retention TTL */
    it("adds the retention TTL without removing cold-storage TTL", async () => {
      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled,
        managedTables: MANAGED_TABLES,
      });

      expect(clickhouseMocks.client.command).toHaveBeenCalledWith({
        query: expect.stringContaining("toDateTime(EndTime) + INTERVAL 49 DAY TO VOLUME 'cold'"),
      });
      expect(clickhouseMocks.client.command).toHaveBeenCalledWith({
        query: expect.stringContaining("_retention_days"),
      });
    });
  });

  describe("when the reconciler is handed a table as managed", () => {
    /** @scenario "The reconciler adds the retention TTL to a table it was handed" */
    it("adds the retention DELETE clause to that table", async () => {
      clickhouseMocks.client.query.mockResolvedValue({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: "default",
            engine_full: "MergeTree ORDER BY (TenantId)",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: ["stored_spans"],
      });

      expect(clickhouseMocks.client.command).toHaveBeenCalledWith({
        query: expect.stringContaining("_retention_days"),
      });
    });
  });

  describe("when the reconciler is handed no managed tables", () => {
    /** @scenario "The reconciler leaves a table it was not handed alone" */
    it("issues no retention clause for a table that carries none", async () => {
      clickhouseMocks.client.query.mockResolvedValue({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: "default",
            engine_full: "MergeTree ORDER BY (TenantId)",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: [],
      });

      expect(clickhouseMocks.client.command).not.toHaveBeenCalled();
    });
  });

  describe("when an unmanaged tiered table already carries a retention TTL", () => {
    /** @scenario "The reconciler keeps a retention TTL a table already carries" */
    it("keeps the retention DELETE clause when the cold TTL is rewritten", async () => {
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full:
              "MergeTree ORDER BY (TenantId) TTL " +
              "toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold', " +
              "if(_retention_days > 0, " +
              "toDateTime(EndTime) + toIntervalDay(_retention_days), " +
              "toDateTime('2106-01-01'))",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled,
        managedTables: [],
        hotDayOverrides: { CLICKHOUSE_COLD_STORAGE_SPANS_TTL_DAYS: "30" },
      });

      const modify = clickhouseMocks.client.command.mock.calls
        .map((call) => (call[0] as { query: string }).query)
        .find((query) => /MODIFY TTL/.test(query));
      expect(modify).toContain("INTERVAL 30 DAY TO VOLUME 'cold'");
      expect(modify).toContain("_retention_days");
    });
  });

  describe("when a managed tiered table already has both cold-storage AND retention TTL", () => {
    /**
     * Reconciler had a bug: it only emitted retention TTL when missing, so a
     * hot-days bump rewrote the cold TTL without it — MODIFY TTL replaces
     * the whole expression atomically, silently dropping the DELETE clause.
     */
    it("preserves the retention TTL when the cold TTL is rewritten", async () => {
      // Table already has both: cold TO VOLUME + retention DELETE on _retention_days
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full:
              "MergeTree ORDER BY (TenantId) TTL " +
              "toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold', " +
              "if(_retention_days > 0, " +
              "toDateTime(EndTime) + toIntervalDay(_retention_days), " +
              "toDateTime('2106-01-01')) DELETE",
          },
        ],
      });

      // Operator bumps hot-days for stored_spans from 49 to 30 via env var
      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled,
        managedTables: MANAGED_TABLES,
        hotDayOverrides: { CLICKHOUSE_COLD_STORAGE_SPANS_TTL_DAYS: "30" },
      });

      const calls = clickhouseMocks.client.command.mock.calls;
      const modifyTtlCall = calls.find((c) => /MODIFY TTL/.test((c[0] as { query: string }).query));
      expect(modifyTtlCall).toBeDefined();
      const query = (modifyTtlCall![0] as { query: string }).query;

      // Must contain the new cold-storage TTL (30 days)
      expect(query).toContain("INTERVAL 30 DAY TO VOLUME 'cold'");
      // And MUST still contain the retention DELETE clause
      expect(query).toContain("_retention_days");
      expect(query).toContain("DELETE");
    });
  });

  describe("when cold storage is disabled on the deployment", () => {
    /**
     * Regression: the reconciler used to early-return when
     * CLICKHOUSE_COLD_STORAGE_ENABLED was unset, silently never installing
     * the DELETE TTL. Retention must reconcile independent of that flag.
     */
    it("still installs the retention DELETE TTL even without cold-storage MOVE", async () => {
      coldStorageEnabled = false;

      // Table currently has no retention TTL at all, even though it's on the
      // tiered policy. Without cold-storage management we should still install
      // retention.
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full:
              "MergeTree ORDER BY (TenantId) TTL toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold'",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled,
        managedTables: MANAGED_TABLES,
      });

      const modifyCalls = clickhouseMocks.client.command.mock.calls.filter((c) =>
        /MODIFY TTL/.test((c[0] as { query: string }).query),
      );
      expect(modifyCalls.length).toBeGreaterThan(0);
      const query = (modifyCalls[0]![0] as { query: string }).query;

      // Retention DELETE clause IS issued
      expect(query).toContain("_retention_days");
      expect(query).toContain("DELETE");
      // Cold MOVE clause is NOT issued — the operator hasn't opted in
      expect(query).not.toContain("TO VOLUME 'cold'");
    });
  });

  describe("when cold storage is disabled and a table still carries the move clause next to its DELETE clauses", () => {
    /** @scenario "Turning cold storage off drops the move clause and keeps the DELETE clauses" */
    it("rewrites the TTL without the move clause, keeping each DELETE clause as stored", async () => {
      const retention =
        "if(_retention_days > 0, toDateTime(StartTime) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))";
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full:
              "ReplicatedReplacingMergeTree ORDER BY (TenantId) TTL " +
              `toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold', ${retention} ` +
              "SETTINGS index_granularity = 8192",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: MANAGED_TABLES,
      });

      expect(clickhouseMocks.client.command).toHaveBeenCalledTimes(1);
      expect(clickhouseMocks.client.command).toHaveBeenCalledWith({
        query: `ALTER TABLE \`default\`.\`stored_spans\` MODIFY TTL ${retention} SETTINGS materialize_ttl_after_modify = 0`,
      });
    });

    it("keeps a DELETE clause the reconciler was not handed, instead of dropping it", async () => {
      const retention =
        "if(_retention_days > 0, toDateTime(StartTime) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))";
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full: `MergeTree ORDER BY (TenantId) TTL toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold', ${retention}`,
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: [],
      });

      const query = (clickhouseMocks.client.command.mock.calls[0]![0] as { query: string }).query;
      expect(query).toContain(`MODIFY TTL ${retention} SETTINGS`);
      expect(query).not.toContain("TO VOLUME");
    });
  });

  describe("when cold storage is disabled and the move clause is the only TTL a table has", () => {
    /** @scenario "Turning cold storage off removes a TTL that only moved parts" */
    it("removes the TTL", async () => {
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full:
              "MergeTree ORDER BY (TenantId) TTL toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold'",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: [],
      });

      expect(clickhouseMocks.client.command).toHaveBeenCalledTimes(1);
      expect(clickhouseMocks.client.command).toHaveBeenCalledWith({
        query: "ALTER TABLE `default`.`stored_spans` REMOVE TTL",
      });
    });
  });

  describe("when cold storage is disabled and a managed table lacks retention but has its own DELETE", () => {
    it("adds the retention clause, keeps the custom DELETE and drops the move clause", async () => {
      const custom = "toDateTime(EndTime) + toIntervalDay(1) DELETE WHERE SpanName = 'TO DISK '";
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full: `MergeTree ORDER BY (TenantId) TTL toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold', ${custom}`,
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: MANAGED_TABLES,
      });

      const query = (clickhouseMocks.client.command.mock.calls[0]![0] as { query: string }).query;
      expect(query).toContain(`MODIFY TTL ${custom},`);
      expect(query).toContain("_retention_days");
      expect(query).not.toContain("TO VOLUME");
    });
  });

  describe("when cold storage is disabled and a DELETE clause quotes the words GROUP BY", () => {
    it("still drops the move clause", async () => {
      const custom = "toDateTime(EndTime) + toIntervalDay(1) DELETE WHERE SpanName = 'GROUP BY'";
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full: `MergeTree ORDER BY (TenantId) TTL toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold', ${custom}`,
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: [],
      });

      expect(clickhouseMocks.client.command).toHaveBeenCalledWith({
        query: `ALTER TABLE \`default\`.\`stored_spans\` MODIFY TTL ${custom} SETTINGS materialize_ttl_after_modify = 0`,
      });
    });
  });

  describe("when cold storage is disabled and the table carries no move clause", () => {
    it("issues no ALTER", async () => {
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: TIERED_STORAGE_POLICY,
            engine_full:
              "MergeTree ORDER BY (TenantId) TTL if(_retention_days > 0, toDateTime(StartTime) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled: false,
        managedTables: MANAGED_TABLES,
      });

      expect(clickhouseMocks.client.command).not.toHaveBeenCalled();
    });
  });

  describe("when a managed table already has retention TTL normalized by ClickHouse", () => {
    /**
     * Regression: hasRetentionTTL() matched on literal "DELETE", but
     * ClickHouse strips that keyword from a normalized TTL — a false
     * negative that re-issued ALTER MODIFY TTL on every migrate run.
     */
    it("does not re-issue the ALTER (recognizes the TTL despite no DELETE keyword)", async () => {
      // engine_full exactly as ClickHouse stores it after our retention ALTER:
      // the `if(...)` retention expression, on a non-tiered policy, WITHOUT the
      // implicit DELETE keyword.
      clickhouseMocks.client.query.mockResolvedValueOnce({
        json: async () => [
          {
            name: "stored_spans",
            storage_policy: "default",
            engine_full:
              "ReplicatedReplacingMergeTree ORDER BY (TenantId) TTL " +
              "if(_retention_days > 0, " +
              "toDateTime(StartTime) + toIntervalDay(_retention_days), " +
              "toDateTime('2106-01-01'))",
          },
        ],
      });

      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled,
        managedTables: MANAGED_TABLES,
      });

      const modifyCalls = clickhouseMocks.client.command.mock.calls.filter((c) =>
        /MODIFY TTL/.test((c[0] as { query: string }).query),
      );
      expect(modifyCalls).toHaveLength(0);
    });
  });

  describe("when CLICKHOUSE_CLUSTER is set (Replicated database)", () => {
    /**
     * A Replicated database (enforced in goose.ts) auto-replicates DDL via
     * Keeper, so ClickHouse rejects `ON CLUSTER` on its tables outright
     * ("INCORRECT_QUERY"). The emitted ALTER must therefore carry no ON CLUSTER.
     */
    it("issues the ALTER without an ON CLUSTER clause", async () => {
      await reconcileTTL({
        connectionUrl: "http://localhost:8123/default",
        coldStorageEnabled,
        managedTables: MANAGED_TABLES,
        clusterName: "main",
      });

      const modifyCalls = clickhouseMocks.client.command.mock.calls.filter((c) =>
        /MODIFY TTL/.test((c[0] as { query: string }).query),
      );
      expect(modifyCalls.length).toBeGreaterThan(0);
      for (const call of modifyCalls) {
        expect((call[0] as { query: string }).query).not.toContain("ON CLUSTER");
      }
    });
  });
});
