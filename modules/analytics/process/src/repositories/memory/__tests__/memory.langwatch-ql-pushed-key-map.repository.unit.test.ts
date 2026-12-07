import { describe, expect, it } from "vitest";

import {
  LWQL_FOREIGN_TENANT_PAGE_SIZE,
  LwqlPushedKeyMapReadBackLimitError,
} from "../../langwatch-ql-pushed-key-map.repository.ts";
import { MemoryLwqlPushedKeyMapRepository } from "../memory.langwatch-ql-pushed-key-map.repository.ts";

const DATABASE = "customer_db";

describe("the memory pushed key map", () => {
  describe("when rows are inserted", () => {
    it("holds them, finds them by tenant, and keeps rows already there", async () => {
      const repository = MemoryLwqlPushedKeyMapRepository.create({
        rows: [{ TenantId: "B", KeyHash: "b-hash" }],
      });

      await repository.insertRows({
        rows: [{ TenantId: "A", KeyHash: "a-hash" }],
        database: DATABASE,
      });

      expect(repository.heldRows()).toEqual([
        { TenantId: "B", KeyHash: "b-hash" },
        { TenantId: "A", KeyHash: "a-hash" },
      ]);
      await expect(
        repository.findPresentRows({ organizationId: "o", tenantIds: ["A"], database: DATABASE }),
      ).resolves.toEqual([{ TenantId: "A", KeyHash: "a-hash" }]);
    });
  });

  describe("when the customer's admin deleted a row and the row is inserted again", () => {
    /** @scenario "A re-insert after the customer deletes a row is not deduplicated away" */
    it("holds the row again", async () => {
      const repository = MemoryLwqlPushedKeyMapRepository.create();
      const row = { TenantId: "A", KeyHash: "a-hash" };
      await repository.insertRows({ rows: [row], database: DATABASE });
      repository.deleteRowsAsCustomerAdmin({ tenantId: "A" });

      await repository.insertRows({ rows: [row], database: DATABASE });

      expect(repository.heldRows()).toEqual([row]);
    });
  });

  describe("when the table holds more rows than twice the tenants", () => {
    /** @scenario "A read-back past its limit stops the reconcile by name and writes nothing" */
    it("fails by name with the organisation id", async () => {
      const repository = MemoryLwqlPushedKeyMapRepository.create({
        rows: ["h1", "h2", "h3"].map((KeyHash) => ({ TenantId: "A", KeyHash })),
      });

      const read = repository.findPresentRows({
        organizationId: "org-7",
        tenantIds: ["A"],
        database: DATABASE,
      });

      await expect(read).rejects.toBeInstanceOf(LwqlPushedKeyMapReadBackLimitError);
      await expect(read).rejects.toMatchObject({ organizationId: "org-7" });
    });
  });

  describe("when the table holds a row for a tenant outside the given ones", () => {
    /** @scenario "A row naming another organisation's project refuses only the organisation being pushed" */
    it("finds that tenant and never deletes its row", async () => {
      const repository = MemoryLwqlPushedKeyMapRepository.create({
        rows: [
          { TenantId: "A", KeyHash: "a-hash" },
          { TenantId: "other-org-project", KeyHash: "x-hash" },
        ],
      });

      await expect(
        repository.findForeignTenantIds({ tenantIds: ["A"], database: DATABASE }),
      ).resolves.toEqual(["other-org-project"]);
      expect(repository.heldRows()).toHaveLength(2);
    });
  });

  describe("when the foreign tenants outnumber one page", () => {
    /** @scenario "A foreign project is found however many of the organisation's own archived projects the key map holds" */
    it("returns them in id order a page at a time, and the page after the last id holds the rest", async () => {
      const archived = Array.from({ length: LWQL_FOREIGN_TENANT_PAGE_SIZE + 1 }, (_, index) => ({
        TenantId: `archived_${String(index).padStart(5, "0")}`,
        KeyHash: "old",
      }));
      const repository = MemoryLwqlPushedKeyMapRepository.create({
        rows: [{ TenantId: "zz_foreign", KeyHash: "x" }, ...archived],
      });

      const first = await repository.findForeignTenantIds({ tenantIds: ["A"], database: DATABASE });
      const second = await repository.findForeignTenantIds({
        tenantIds: ["A"],
        database: DATABASE,
        afterTenantId: first.at(-1) ?? "",
      });

      expect(first).toEqual(
        archived.slice(0, LWQL_FOREIGN_TENANT_PAGE_SIZE).map((r) => r.TenantId),
      );
      expect(second).toEqual([archived[LWQL_FOREIGN_TENANT_PAGE_SIZE]?.TenantId, "zz_foreign"]);
    });
  });
});
