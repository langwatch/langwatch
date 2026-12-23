/**
 * @vitest-environment node
 * Suspension's one statement on Postgres (ADR-209): the person's keys in every organization and
 * every key of the organizations named, nothing else, and nothing the second time.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaApiKeyRepository } from "../prisma.api-key.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("revoking keys for a suspension on Postgres", () => {
  const ns = `apikey-suspend-${randomUUID().slice(0, 8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:api-key:test:suspension"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const repository = PrismaApiKeyRepository.create({ prisma });
  const suspended = `user-${ns}`;
  const other = `other-${ns}`;
  const organizationIds: string[] = [];
  const ids: Record<string, string> = {};

  const key = async (name: string, organizationId: string, userId: string | null) => {
    const row = await prisma.apiKey.create({
      data: {
        name: `${name}-${ns}`,
        lookupId: `lookup-${randomUUID()}`,
        hashedSecret: `hashed-${randomUUID()}`,
        organizationId,
        userId,
      },
    });
    ids[name] = row.id;
  };

  beforeAll(async () => {
    for (const slug of ["own", "shared", "elsewhere"]) {
      const organization = await prisma.organization.create({
        data: { name: "ACME", slug: `--${ns}-${slug}` },
      });
      organizationIds.push(organization.id);
    }
    const [own, shared, elsewhere] = organizationIds as [string, string, string];
    await key("ownInShared", shared, suspended);
    await key("ownInOwn", own, suspended);
    await key("serviceInOwn", own, null);
    await key("otherInShared", shared, other);
    await key("otherElsewhere", elsewhere, other);
  });

  afterAll(async () => {
    await prisma.apiKey.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await prisma.$disconnect();
  });

  describe("given the person's keys, their own organization's keys and someone else's", () => {
    describe("when the suspension revokes them twice", () => {
      /** @scenario "A suspension revokes the person's keys and their sole-member organizations' keys" */
      it("revokes exactly the person's and the named organization's keys once, cause suspended", async () => {
        const [own] = organizationIds as [string];

        const first = await repository.revokeForSuspension({
          userId: suspended,
          organizationIds: [own],
          cause: "suspended",
        });
        const second = await repository.revokeForSuspension({
          userId: suspended,
          organizationIds: [own],
          cause: "suspended",
        });

        expect(first.map((row) => row.id)).toHaveLength(3);
        expect(first.map((row) => row.id)).toEqual(
          expect.arrayContaining([ids.ownInShared, ids.ownInOwn, ids.serviceInOwn]),
        );
        expect(second).toEqual([]);
        const rows = await prisma.apiKey.findMany({
          where: { organizationId: { in: organizationIds } },
          select: { id: true, revokedAt: true, revocationCause: true },
        });
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const name of ["ownInShared", "ownInOwn", "serviceInOwn"]) {
          expect(byId.get(ids[name]!)?.revocationCause).toBe("suspended");
          expect(byId.get(ids[name]!)?.revokedAt).not.toBeNull();
        }
        for (const name of ["otherInShared", "otherElsewhere"]) {
          expect(byId.get(ids[name]!)?.revokedAt).toBeNull();
        }
      });

      /** @scenario "A suspension revokes the person's keys and their sole-member organizations' keys" */
      it("revokes only the person's own keys when no organization is named", async () => {
        const [, , elsewhere] = organizationIds as [string, string, string];
        const lone = `lone-${ns}`;
        await key("lonePersonal", elsewhere, lone);
        await key("loneNeighbour", elsewhere, `neighbour-${ns}`);

        const answer = await repository.revokeForSuspension({
          userId: lone,
          organizationIds: [],
          cause: "suspended",
        });

        expect(answer.map((row) => row.id)).toEqual([ids.lonePersonal]);
        const neighbour = await prisma.apiKey.findUnique({ where: { id: ids.loneNeighbour! } });
        expect(neighbour?.revokedAt).toBeNull();
      });

      /** @scenario A suspension revokes the keys that descend from the person in every organisation */
      it("revokes a service key that descends from the person in a shared organisation", async () => {
        const [, shared] = organizationIds as [string, string];
        const descended = `descended-${ns}`;
        const serviceKeyOf = (lineageUserId: string) =>
          prisma.apiKey.create({
            data: {
              name: `service-${lineageUserId}`,
              lookupId: `lookup-${randomUUID()}`,
              hashedSecret: `hashed-${randomUUID()}`,
              organizationId: shared,
              userId: null,
              lineageUserId,
            },
          });
        const fromPerson = await serviceKeyOf(descended);
        const fromNeighbour = await serviceKeyOf(`neighbour-${ns}`);

        const answer = await repository.revokeForSuspension({
          userId: descended,
          organizationIds: [],
          cause: "suspended",
        });

        expect(answer.map((row) => row.id)).toEqual([fromPerson.id]);
        const kept = await prisma.apiKey.findUnique({ where: { id: fromNeighbour.id } });
        expect(kept?.revokedAt).toBeNull();
      });

      /** @scenario "A key being created as the suspension runs is never activated" */
      it("refuses to activate a key written revoked before the suspension reached it", async () => {
        const [, , elsewhere] = organizationIds as [string, string, string];
        const pending = await prisma.apiKey.create({
          data: {
            name: `pending-${ns}`,
            lookupId: `lookup-${randomUUID()}`,
            hashedSecret: `hashed-${randomUUID()}`,
            organizationId: elsewhere,
            userId: null,
            revokedAt: new Date(),
          },
        });

        const answer = await repository.revokeForSuspension({
          userId: `nobody-${ns}`,
          organizationIds: [elsewhere],
          cause: "suspended",
        });

        expect(answer.map((row) => row.id)).not.toContain(pending.id);
        await expect(
          repository.activate({ id: pending.id, organizationId: pending.organizationId }),
        ).rejects.toMatchObject({
          code: "api_key_already_revoked",
        });
      });

      /** @scenario "A key left waiting longer than a day is never activated" */
      it("activates a key that waited less than a day", async () => {
        const [, , elsewhere] = organizationIds as [string, string, string];
        const fresh = await prisma.apiKey.create({
          data: {
            name: `fresh-${ns}`,
            lookupId: `lookup-${randomUUID()}`,
            hashedSecret: `hashed-${randomUUID()}`,
            organizationId: elsewhere,
            userId: null,
            revokedAt: new Date(nowEpochMs() - 60 * 60 * 1000),
          },
        });

        await expect(
          repository.activate({ id: fresh.id, organizationId: fresh.organizationId }),
        ).resolves.toMatchObject({
          revokedAt: null,
        });
      });

      /** @scenario "A key left waiting longer than a day is never activated" */
      it("refuses to activate a key that waited more than a day", async () => {
        const [, , elsewhere] = organizationIds as [string, string, string];
        const stale = await prisma.apiKey.create({
          data: {
            name: `stale-${ns}`,
            lookupId: `lookup-${randomUUID()}`,
            hashedSecret: `hashed-${randomUUID()}`,
            organizationId: elsewhere,
            userId: null,
            revokedAt: new Date(Date.UTC(2020, 0, 1)),
          },
        });

        await expect(
          repository.activate({ id: stale.id, organizationId: stale.organizationId }),
        ).rejects.toMatchObject({
          code: "api_key_already_revoked",
        });
      });

      /** @scenario "A key left waiting longer than a day is never activated" */
      it("stamps a key that waited less than two days", async () => {
        const [, , elsewhere] = organizationIds as [string, string, string];
        const waiting = await prisma.apiKey.create({
          data: {
            name: `waiting-${ns}`,
            lookupId: `lookup-${randomUUID()}`,
            hashedSecret: `hashed-${randomUUID()}`,
            organizationId: elsewhere,
            userId: null,
            revokedAt: new Date(nowEpochMs() - 36 * 60 * 60 * 1000),
          },
        });

        await repository.revokeForSuspension({
          userId: `nobody-${ns}`,
          organizationIds: [elsewhere],
          cause: "suspended",
        });

        const row = await prisma.apiKey.findUnique({ where: { id: waiting.id } });
        expect(row?.revocationCause).toBe("suspended");
      });
    });
  });

  describe("given an activation and a suspension reach one waiting key at once", () => {
    const pendingKey = async (name: string) => {
      const [, , elsewhere] = organizationIds as [string, string, string];
      return prisma.apiKey.create({
        data: {
          name: `${name}-${ns}`,
          lookupId: `lookup-${randomUUID()}`,
          hashedSecret: `hashed-${randomUUID()}`,
          organizationId: elsewhere,
          userId: `racer-${ns}`,
          revokedAt: new Date(nowEpochMs() - 60 * 1000),
        },
      });
    };

    /** @scenario "A key activation and a suspension racing on one key never leave it usable" */
    it("refuses the activation that waited on the suspension's lock", async () => {
      const raced = await pendingKey("raced-activation");
      let activation: Promise<unknown> | undefined;

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          ${skipTenantCheck({
            // Stands in for the suspension's statement holding this one key.
            SKIP_TENANT_CHECK: true,
          })}
          SELECT "id" FROM "ApiKey" WHERE "id" = ${raced.id} FOR UPDATE`;
        activation = repository
          .activate({ id: raced.id, organizationId: raced.organizationId })
          .catch((error: unknown) => error);
        await blockedBy({ holder: tx, prisma });
        await tx.$executeRaw`
          ${skipTenantCheck({
            // The suspension's stamp on the key it holds.
            SKIP_TENANT_CHECK: true,
          })}
          UPDATE "ApiKey" SET "revocationCause" = 'suspended' WHERE "id" = ${raced.id}`;
      });

      await expect(activation).resolves.toMatchObject({ code: "api_key_already_revoked" });
    });

    /** @scenario "A key activation and a suspension racing on one key never leave it usable" */
    it("revokes as live the key whose activation the suspension waited on", async () => {
      const raced = await pendingKey("raced-suspension");
      let suspension: Promise<{ id: string }[]> | undefined;

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          ${skipTenantCheck({
            // Stands in for the activation's statement holding this one key.
            SKIP_TENANT_CHECK: true,
          })}
          UPDATE "ApiKey" SET "revokedAt" = NULL WHERE "id" = ${raced.id}`;
        suspension = repository.revokeForSuspension({
          userId: `racer-${ns}`,
          organizationIds: [],
          cause: "suspended",
        });
        await blockedBy({ holder: tx, prisma });
      });

      const revoked = await suspension;
      expect(revoked?.map((row) => row.id)).toContain(raced.id);
      const row = await prisma.apiKey.findUnique({ where: { id: raced.id } });
      expect(row).toMatchObject({ revocationCause: "suspended" });
      expect(row?.revokedAt).not.toBeNull();
    });
  });
});

/** Waits until the statement under test is queued behind the lock `holder`'s transaction holds. */
async function blockedBy({
  holder,
  prisma,
}: {
  holder: Pick<PrismaClient, "$queryRaw">;
  prisma: Pick<PrismaClient, "$queryRaw">;
}): Promise<void> {
  const [own] = await holder.$queryRaw<{ pid: number }[]>`
    ${skipTenantCheck({
      // The test transaction's own server process, no tenant data.
      SKIP_TENANT_CHECK: true,
    })}
    SELECT pg_backend_pid() AS "pid"`;
  for (let tries = 0; tries < 100; tries++) {
    const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
      ${skipTenantCheck({
        // Reads the server's own activity table, no tenant data.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT count(*)::int AS "waiting" FROM pg_stat_activity
       WHERE ${own?.pid ?? 0}::int = ANY(pg_blocking_pids("pid"))`;
    if ((row?.waiting ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the statement under test was never blocked by the test transaction");
}
