import { randomUUID } from "node:crypto";

/** The pushed key map against a real ClickHouse: dedup, the capped read-back, binding. */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startMigratedClickHouse } from "../../../__tests__/migrated-clickhouse.harness.ts";
import type { ClickHouseAdminStatements } from "../../langwatch-ql-provisioning.repository.ts";
import {
  LWQL_FOREIGN_TENANT_PAGE_SIZE,
  LwqlPushedKeyMapReadBackLimitError,
} from "../../langwatch-ql-pushed-key-map.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../clickhouse.langwatch-ql-pushed-key-map.repository.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

function statementsOver(client: ClickHouseClient): ClickHouseAdminStatements {
  return {
    command: async (query) => {
      await client.command({ query });
    },
    rows: async (query, params) => {
      const result = await client.query({
        query,
        format: "JSONEachRow",
        query_params: { ...params },
      });
      return result.json();
    },
    insert: async ({ table, rows, settings }) => {
      await client.insert({
        table,
        values: [...rows],
        format: "JSONEachRow",
        clickhouse_settings: { ...settings },
      });
    },
  };
}

describe.skipIf(!enabled)("LwqlPushedKeyMapClickHouseRepository against ClickHouse", () => {
  let client: ClickHouseClient;
  let repository: LwqlPushedKeyMapClickHouseRepository;
  let database: string;

  async function present(tenantIds: string[]) {
    return repository.findPresentRows({ organizationId: "org-1", tenantIds, database });
  }

  beforeAll(async () => {
    ({ client } = await startMigratedClickHouse());
    database = `lwql_pushed_${randomUUID().replaceAll("-", "")}`;
    await client.command({ query: `CREATE DATABASE ${database}` });
    repository = LwqlPushedKeyMapClickHouseRepository.create({
      statements: statementsOver(client),
    });
  });

  // The suite's own database only: the harness's client is shared and stays open.
  afterAll(async () => {
    await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
  });

  // A fresh table per test, deduplication log included, so no test reads another's rows.
  beforeEach(async () => {
    await client.command({ query: `DROP TABLE IF EXISTS ${database}.lwql_project_keys SYNC` });
    await client.command({
      query:
        `CREATE TABLE ${database}.lwql_project_keys (KeyHash String, TenantId String) ` +
        "ENGINE = MergeTree ORDER BY KeyHash SETTINGS non_replicated_deduplication_window = 100",
    });
  });

  describe("when the customer deleted a pushed row and it is pushed again", () => {
    /** @scenario "A re-insert after the customer deletes a row is not deduplicated away" */
    it("holds the row again, where a repeated token would have dropped it", async () => {
      const row = { TenantId: "dedup-a", KeyHash: "h-a" };
      await repository.insertRows({ rows: [row], database });
      await client.command({
        query: `ALTER TABLE ${database}.lwql_project_keys DELETE WHERE TenantId = 'dedup-a'`,
        clickhouse_settings: { mutations_sync: "2" },
      });
      await expect(present(["dedup-a"])).resolves.toEqual([]);

      await repository.insertRows({ rows: [row], database });

      await expect(present(["dedup-a"])).resolves.toEqual([row]);
    });
  });

  describe("when the table holds more rows than twice the tenants", () => {
    /** @scenario "A read-back past its limit stops the reconcile by name and writes nothing" */
    it("fails by name and reads no more than the limit", async () => {
      const rows = ["1", "2", "3", "4", "5"].map((n) => ({ TenantId: "cap-a", KeyHash: `h${n}` }));
      await client.insert({
        table: `${database}.lwql_project_keys`,
        values: rows,
        format: "JSONEachRow",
      });

      await expect(present(["cap-a", "cap-b"])).rejects.toBeInstanceOf(
        LwqlPushedKeyMapReadBackLimitError,
      );
    });
  });

  describe("when the table holds a row for a tenant outside the given ones", () => {
    /** @scenario "A row naming another organisation's project refuses only the organisation being pushed" */
    it("finds that tenant and deletes nothing", async () => {
      await repository.insertRows({
        rows: [
          { TenantId: "own-a", KeyHash: "ha" },
          { TenantId: "foreign-x", KeyHash: "hx" },
        ],
        database,
      });

      const foreign = await repository.findForeignTenantIds({ tenantIds: ["own-a"], database });

      expect(foreign).toContain("foreign-x");
      expect(foreign).not.toContain("own-a");
      await expect(present(["foreign-x"])).resolves.toHaveLength(1);
    });
  });

  describe("when the organisation's own archived tenants outnumber one foreign page", () => {
    /** @scenario "A foreign project is found however many of the organisation's own archived projects the key map holds" */
    it("pages in id order, so the foreign tenant sorting after them all is on a later page", async () => {
      const archived = Array.from({ length: LWQL_FOREIGN_TENANT_PAGE_SIZE + 1 }, (_, index) => ({
        TenantId: `arch_${String(index).padStart(5, "0")}`,
        KeyHash: "old",
      }));
      await repository.insertRows({
        rows: [...archived, { TenantId: "zz_foreign", KeyHash: "hz" }],
        database,
      });

      const first = await repository.findForeignTenantIds({ tenantIds: ["own-live"], database });
      const second = await repository.findForeignTenantIds({
        tenantIds: ["own-live"],
        database,
        afterTenantId: first.at(-1) ?? "",
      });

      expect(first).toEqual(
        archived.slice(0, LWQL_FOREIGN_TENANT_PAGE_SIZE).map((r) => r.TenantId),
      );
      expect(second).toEqual([archived[LWQL_FOREIGN_TENANT_PAGE_SIZE]?.TenantId, "zz_foreign"]);
    });
  });

  describe("when a tenant id carries quotes and SQL", () => {
    /** @scenario "A pushed row carries a project id and an organisation-bound hash only" */
    it("is bound as a parameter, matches nothing and breaks no statement", async () => {
      const hostile = "x') OR TenantId != '";
      await repository.insertRows({ rows: [{ TenantId: "own-b", KeyHash: "hb" }], database });

      await expect(present([hostile])).resolves.toEqual([]);
      const foreign = await repository.findForeignTenantIds({ tenantIds: [hostile], database });

      expect(foreign).toContain("own-b");
    });
  });
});
