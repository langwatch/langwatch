import { guardProjectId } from "@langwatch/prisma-client";
import { describe, expect, it, vi } from "vitest";

import type { PrismaOrganizationTenantDatabase } from "../prisma.organization-tenant-source.repository.ts";
import { PrismaOrganizationTenantSourceRepository } from "../prisma.organization-tenant-source.repository.ts";
import type { PrismaUserTenantDatabase } from "../prisma.user-tenant-source.repository.ts";
import { PrismaUserTenantSourceRepository } from "../prisma.user-tenant-source.repository.ts";

/**
 * The guard's raw-query half reads the SQL TEXT, so only a real run says
 * whether these walks are allowed — and a refusal is not one tenant failing:
 * a throw rejects the pass, so no process serves.
 */

const walkedRows = {
  findMany: async () => [],
};

/** The `[sql, ...values]` shape the query extension hands the guard for an unsafe raw query;
 *  the ledger schema lookup is answered first, the walk second. */
function guardedPrisma(rows: unknown[]): {
  prisma: PrismaOrganizationTenantDatabase & PrismaUserTenantDatabase;
  queryRaw: ReturnType<typeof vi.fn>;
} {
  const queryRaw = vi.fn().mockResolvedValue(rows);

  return {
    prisma: {
      organization: walkedRows,
      user: walkedRows,
      $queryRawUnsafe: async <Row>(query: string, ...values: unknown[]): Promise<Row[]> => {
        let answered: unknown[] = [];
        await guardProjectId(
          {
            model: void 0,
            action: "queryRawUnsafe",
            args: [query, ...values],
            dataPath: [],
            runInTransaction: false,
          } as never,
          async () => {
            answered = query.includes("current_schema()")
              ? [{ schema: "public" }]
              : await queryRaw(query, ...values);

            return answered;
          },
        );

        return answered as Row[];
      },
    },
    queryRaw,
  };
}

describe("given a pass asks which tenants still have work for its migrations", () => {
  /** @scenario "A pass may ask which tenants have work left across the whole installation" */
  it("accepts the installation-wide walk over users rather than refusing the pass", async () => {
    const { prisma, queryRaw } = guardedPrisma([{ id: "user-1" }]);

    await expect(
      PrismaUserTenantSourceRepository.create({ prisma })
        .pendingFor({ migrationNames: ["identity:identifier-backfill"] })
        .findTenantIdsAfter({ cursor: null, limit: 100 }),
    ).resolves.toEqual(["user-1"]);
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(queryRaw.mock.calls[0]?.[0]).toContain('"_langwatch_upgrade_tenant_state"');
  });

  /** @scenario "A pass may ask which tenants have work left across the whole installation" */
  it("accepts the installation-wide walk over organizations too", async () => {
    const { prisma, queryRaw } = guardedPrisma([{ id: "org-1" }]);

    await expect(
      PrismaOrganizationTenantSourceRepository.create({ prisma })
        .pendingFor({ migrationNames: ["authz:engine"] })
        .findTenantIdsAfter({ cursor: "org-0", limit: 100 }),
    ).resolves.toEqual(["org-1"]);
    expect(queryRaw).toHaveBeenCalledOnce();
  });

  /** @scenario "A pass may ask which tenants have work left across the whole installation" */
  it("accepts the installation-wide opening of organizations with a first project", async () => {
    const { prisma, queryRaw } = guardedPrisma([{ tenant_id: "org-1" }, { tenant_id: "org-2" }]);

    await expect(
      PrismaOrganizationTenantSourceRepository.create({ prisma }).reopenForNewProjects({
        migrationNames: ["monitor:move-to-queries"],
      }),
    ).resolves.toBe(2);
    expect(queryRaw).toHaveBeenCalledOnce();
  });

  /** @scenario "A pass may ask which tenants have work left across the whole installation" */
  /** @scenario "A pass with no migrations to drive visits nobody" */
  it("asks nothing at all when the pass drives no migrations", async () => {
    const { prisma, queryRaw } = guardedPrisma([{ id: "user-1" }]);

    await expect(
      PrismaUserTenantSourceRepository.create({ prisma })
        .pendingFor({ migrationNames: [] })
        .findTenantIdsAfter({ cursor: null, limit: 100 }),
    ).resolves.toEqual([]);
    await expect(
      PrismaOrganizationTenantSourceRepository.create({ prisma })
        .pendingFor({ migrationNames: [] })
        .findTenantIdsAfter({ cursor: null, limit: 100 }),
    ).resolves.toEqual([]);
    await expect(
      PrismaOrganizationTenantSourceRepository.create({ prisma }).reopenForNewProjects({
        migrationNames: [],
      }),
    ).resolves.toBe(0);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
