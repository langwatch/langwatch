import { describe, expect, it, vi } from "vitest";

import type { ClickHouseAdminStatements } from "../../langwatch-ql-provisioning.repository.ts";
import {
  LWQL_FOREIGN_TENANT_PAGE_SIZE,
  LwqlPushedKeyMapReadBackLimitError,
} from "../../langwatch-ql-pushed-key-map.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../clickhouse.langwatch-ql-pushed-key-map.repository.ts";

function repositoryOver(answer: Record<string, unknown>[] = []) {
  const rows = vi.fn<ClickHouseAdminStatements["rows"]>(async () => answer);
  const insert = vi.fn<ClickHouseAdminStatements["insert"]>(async () => undefined);
  const statements: ClickHouseAdminStatements = {
    command: () => Promise.reject(new Error("this repository runs no command")),
    rows,
    insert,
  };
  return { rows, insert, repository: LwqlPushedKeyMapClickHouseRepository.create({ statements }) };
}

describe("the pushed key map over ClickHouse statements", () => {
  describe("when tenants are read", () => {
    it("binds the tenant ids as an array parameter and never inlines them", async () => {
      const { rows, repository } = repositoryOver();
      const hostile = "x') OR 1=1 --";

      await repository.findPresentRows({
        organizationId: "o",
        tenantIds: [hostile],
        database: "db",
      });
      await repository.findForeignTenantIds({ tenantIds: [hostile], database: "db" });

      for (const [sql, params] of rows.mock.calls) {
        expect(sql).not.toContain(hostile);
        expect(sql).toContain("{tenantIds:Array(String)}");
        expect(params?.tenantIds).toEqual([hostile]);
      }
    });

    it("caps the read-back one past twice the tenants", async () => {
      const { rows, repository } = repositoryOver();

      await repository.findPresentRows({
        organizationId: "o",
        tenantIds: ["a", "b"],
        database: "db",
      });

      expect(rows.mock.calls[0]?.[1]?.limit).toBe(5);
    });

    /** @scenario "A foreign project is found however many of the organisation's own archived projects the key map holds" */
    it("reads foreign tenants a page at a time in id order, after the bound cursor", async () => {
      const { rows, repository } = repositoryOver();

      await repository.findForeignTenantIds({ tenantIds: ["a"], database: "db" });
      await repository.findForeignTenantIds({
        tenantIds: ["a"],
        database: "db",
        afterTenantId: "x') OR 1=1 --",
      });

      const [first, second] = rows.mock.calls;
      expect(first?.[0]).toContain("TenantId > {afterTenantId:String}");
      expect(first?.[0]).toContain("ORDER BY TenantId");
      expect(first?.[1]).toMatchObject({ afterTenantId: "", limit: LWQL_FOREIGN_TENANT_PAGE_SIZE });
      expect(second?.[0]).not.toContain("OR 1=1");
      expect(second?.[1]?.afterTenantId).toBe("x') OR 1=1 --");
    });

    it("fails by name when the server returns more than twice the tenants", async () => {
      const { repository } = repositoryOver(
        ["1", "2", "3"].map((KeyHash) => ({ TenantId: "a", KeyHash })),
      );

      await expect(
        repository.findPresentRows({ organizationId: "o", tenantIds: ["a"], database: "db" }),
      ).rejects.toBeInstanceOf(LwqlPushedKeyMapReadBackLimitError);
    });
  });

  describe("when rows are inserted", () => {
    it("writes one synchronous block with a fresh token each time and only the two columns", async () => {
      const { insert, repository } = repositoryOver();
      const row = { TenantId: "A", KeyHash: "h" };

      await repository.insertRows({ rows: [row], database: "db" });
      await repository.insertRows({ rows: [row], database: "db" });

      const [first, second] = insert.mock.calls.map(([call]) => call);
      expect(first?.table).toBe("db.lwql_project_keys");
      expect(first?.rows).toEqual([row]);
      expect(first?.settings?.async_insert).toBe(0);
      expect(first?.settings?.insert_deduplication_token).not.toBe(
        second?.settings?.insert_deduplication_token,
      );
    });

    it("writes nothing for no rows", async () => {
      const { insert, repository } = repositoryOver();

      await repository.insertRows({ rows: [], database: "db" });

      expect(insert).not.toHaveBeenCalled();
    });
  });
});
