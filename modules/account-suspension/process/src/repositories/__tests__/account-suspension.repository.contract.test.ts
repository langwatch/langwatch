/**
 * @vitest-environment node
 * The suspension table, stated once and run against the memory twin and, when a test database
 * is named at `LANGWATCH_TEST_DATABASE_URL`, Postgres: one open row per person, the claims and
 * the prior state that only grows (ADR-209).
 */
import { randomUUID } from "node:crypto";

import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { ZERO_COUNTS } from "../../rules/account-suspension.rules.ts";
import type { AccountSuspensionRepository } from "../account-suspension.repository.ts";
import { MemoryAccountSuspensionRepository } from "../memory/memory.account-suspension.repository.ts";
import { PrismaAccountSuspensionRepository } from "../prisma/prisma.account-suspension.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const AT = Temporal.Instant.from("2026-11-28T10:00:00Z");
const ACTOR = { kind: "operator", operatorUserId: "user_olivia" } as const;
const prisma = DB_URL
  ? new PrismaClient({ adapter: PrismaDriverAdapterService.create().create(DB_URL).adapter })
  : null;
const written: string[] = [];

afterAll(async () => {
  await prisma?.accountSuspension.deleteMany({ where: { userId: { in: written } } });
  await prisma?.$disconnect();
});

function contract({ name, make }: { name: string; make: () => AccountSuspensionRepository }): void {
  describe(`AccountSuspensionRepository on ${name}`, () => {
    const run = randomUUID().slice(0, 8);
    const userId = `user_sam_${run}`;
    written.push(userId);
    const repository = make();

    /** @scenario "A suspension is recorded once per person in Postgres" */
    it("keeps one open suspension per person, records prior state and lifts once", async () => {
      const base = { userId, reason: "abuse report", actor: ACTOR, wasDeactivated: false };
      const first = `suspension_a_${run}`;

      await expect(
        repository.createOpen({ ...base, id: first, counts: ZERO_COUNTS, suspendedAt: AT }),
      ).resolves.toBe(true);
      await expect(
        repository.createOpen({
          ...base,
          id: `suspension_b_${run}`,
          counts: ZERO_COUNTS,
          suspendedAt: AT,
        }),
      ).resolves.toBe(false);
      expect((await repository.findOpen({ userId })).map((row) => row.id)).toEqual([first]);

      await repository.recordPrior({ id: first, disabledOrganizationIds: ["org_a", "org_b"] });
      await repository.recordPrior({ id: first, disabledOrganizationIds: ["org_b", "org_c"] });
      const [recorded] = await repository.findById({ id: first });
      expect((recorded?.disabledOrganizationIds ?? []).toSorted()).toEqual([
        "org_a",
        "org_b",
        "org_c",
      ]);

      await expect(
        repository.finishRun({
          id: first,
          counts: { ...ZERO_COUNTS, apiKeys: 2 },
          failedSteps: [],
          needsHuman: [],
        }),
      ).resolves.toBe(true);
      expect((await repository.findById({ id: first }))[0]).toMatchObject({
        status: "active",
        counts: { apiKeys: 2 },
      });

      const lift = { id: first, liftedByUserId: "user_olivia", liftReason: "appeal", at: AT };
      await expect(repository.claimLift(lift)).resolves.toBe(true);
      await expect(repository.claimLift(lift)).resolves.toBe(false);
      await expect(
        repository.finishRun({ id: first, counts: ZERO_COUNTS, failedSteps: [], needsHuman: [] }),
      ).resolves.toBe(false);
      expect(await repository.findOpen({ userId })).toEqual([]);
      expect((await repository.findNewest({ userId }))[0]?.id).toBe(first);

      await expect(
        repository.createOpen({
          ...base,
          id: `suspension_c_${run}`,
          counts: ZERO_COUNTS,
          suspendedAt: AT.add({ seconds: 1 }),
        }),
      ).resolves.toBe(true);
    });
  });
}

contract({ name: "memory", make: () => MemoryAccountSuspensionRepository.create() });
if (prisma) {
  contract({ name: "Postgres", make: () => PrismaAccountSuspensionRepository.create(prisma) });
}
