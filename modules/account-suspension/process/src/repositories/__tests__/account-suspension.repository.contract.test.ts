/**
 * @vitest-environment node
 * The suspension table, stated once and run against the memory twin and, when a test database
 * is named at `LANGWATCH_TEST_DATABASE_URL`, Postgres: one open row per person, the claims and
 * the prior state that only grows (ADR-209).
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
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { ZERO_COUNTS } from "../../rules/account-suspension.rules.ts";
import type { AccountSuspensionRepository } from "../account-suspension.repository.ts";
import { MemoryAccountSuspensionRepository } from "../memory/memory.account-suspension.repository.ts";
import { PrismaAccountSuspensionRepository } from "../prisma/prisma.account-suspension.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const AT = Temporal.Instant.from("2026-11-28T10:00:00Z");
const ACTOR = { kind: "operator", operatorUserId: "user_olivia" } as const;
// The production connection, tenancy guard included, so a statement it refuses fails here.
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:account-suspension:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;
const prisma = connection?.client ?? null;
const written: string[] = [];

afterAll(async () => {
  try {
    await prisma?.accountSuspension.deleteMany({ where: { userId: { in: written } } });
  } finally {
    await connection?.closeOnce();
  }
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
          status: "active",
          counts: { ...ZERO_COUNTS, apiKeys: 2 },
          failedSteps: [],
          needsHuman: [],
          retries: 0,
          at: AT,
        }),
      ).resolves.toBe(true);
      expect((await repository.findById({ id: first }))[0]).toMatchObject({
        status: "active",
        counts: { apiKeys: 2 },
      });

      const lift = {
        id: first,
        liftedByUserId: "user_olivia",
        liftReason: "appeal",
        at: AT,
        attemptId: "attempt_1",
      };
      await expect(repository.claimLift(lift)).resolves.toBe(true);
      await expect(repository.claimLift(lift)).resolves.toBe(false);
      expect((await repository.findById({ id: first }))[0]?.status).toBe("lifting");
      expect((await repository.findUnlifted({ userId })).map((row) => row.id)).toEqual([first]);
      await expect(
        repository.beginLiftAttempt({ id: first, attemptId: "attempt_2" }),
      ).resolves.toBe(true);
      await repository.finishLift({ id: first, attemptId: "attempt_1" });
      expect((await repository.findById({ id: first }))[0]?.status).toBe("lifting");
      await expect(
        repository.finishRun({
          id: first,
          status: "active",
          counts: ZERO_COUNTS,
          failedSteps: [],
          needsHuman: [],
          retries: 0,
          at: AT,
        }),
      ).resolves.toBe(false);
      await repository.finishLift({ id: first, attemptId: "attempt_2" });
      expect((await repository.findById({ id: first }))[0]?.status).toBe("lifted");
      expect(await repository.findOpen({ userId })).toEqual([]);
      expect(await repository.findUnlifted({ userId })).toEqual([]);
      await expect(
        repository.beginLiftAttempt({ id: first, attemptId: "attempt_3" }),
      ).resolves.toBe(false);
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

    /** @scenario "Postgres refuses a new suspension while a lift is still restoring" */
    /** @scenario "A reopened lift is finished only by the attempt that takes it over" */
    it("refuses a new open row while the person's lift is still restoring", async () => {
      const liftingUser = `user_lifting_${run}`;
      written.push(liftingUser);
      const base = { userId: liftingUser, reason: "abuse report", actor: ACTOR };
      const first = `suspension_lifting_${run}`;
      await repository.createOpen({
        ...base,
        id: first,
        wasDeactivated: false,
        counts: ZERO_COUNTS,
        suspendedAt: AT,
      });
      await repository.claimLift({
        id: first,
        liftedByUserId: "user_olivia",
        liftReason: "appeal",
        at: AT,
        attemptId: "attempt_lifting",
      });
      const next = {
        ...base,
        id: `suspension_next_${run}`,
        wasDeactivated: false,
        counts: ZERO_COUNTS,
        suspendedAt: AT.add({ seconds: 1 }),
      };

      await expect(repository.createOpen(next)).resolves.toBe(false);
      await repository.finishLift({ id: first, attemptId: "attempt_lifting" });
      await expect(repository.reopenLift({ id: first })).resolves.toBe(true);
      expect((await repository.findById({ id: first }))[0]?.status).toBe("lifting");
      await repository.finishLift({ id: first, attemptId: "attempt_lifting" });
      expect((await repository.findById({ id: first }))[0]?.status).toBe("lifting");
      await repository.beginLiftAttempt({ id: first, attemptId: "attempt_reopened" });
      await repository.finishLift({ id: first, attemptId: "attempt_reopened" });
      await expect(repository.createOpen(next)).resolves.toBe(true);
      await expect(repository.reopenLift({ id: first })).resolves.toBe(false);
      expect((await repository.findById({ id: first }))[0]?.status).toBe("lifted");
      await expect(repository.reopenLift({ id: next.id })).resolves.toBe(false);
    });

    /** @scenario "A signed first suspension is refused when another came and went meanwhile" */
    it("writes a new row only while the person's newest suspension is the one expected", async () => {
      const guardedUser = `user_guarded_${run}`;
      written.push(guardedUser);
      const base = {
        userId: guardedUser,
        reason: "abuse report",
        actor: ACTOR,
        wasDeactivated: false,
        counts: ZERO_COUNTS,
      };
      const earlier = `suspension_earlier_${run}`;
      await repository.createOpen({ ...base, id: earlier, suspendedAt: AT });
      await repository.claimLift({
        id: earlier,
        liftedByUserId: "user_olivia",
        liftReason: "appeal",
        at: AT,
        attemptId: "attempt_earlier",
      });
      await repository.finishLift({ id: earlier, attemptId: "attempt_earlier" });
      const next = {
        ...base,
        wasDeactivated: true,
        id: `suspension_guarded_${run}`,
        suspendedAt: AT.add({ seconds: 1 }),
      };

      await expect(repository.createOpen(next, { newestId: null })).resolves.toBe(false);
      await expect(repository.createOpen(next, { newestId: earlier })).resolves.toBe(true);
      await repository.markFoundActive({ id: next.id });
      expect((await repository.findById({ id: next.id }))[0]?.wasDeactivated).toBe(false);
    });

    /** @scenario "A later suspension sorts after the earlier ones whatever its server's clock says" */
    it("orders a person's suspensions by when they were written", async () => {
      const skewedUser = `user_skewed_${run}`;
      written.push(skewedUser);
      const base = {
        userId: skewedUser,
        reason: "abuse report",
        actor: ACTOR,
        wasDeactivated: false,
        counts: ZERO_COUNTS,
      };
      const earlier = `suspension_ahead_${run}`;
      await repository.createOpen({ ...base, id: earlier, suspendedAt: AT.add({ minutes: 5 }) });
      const lift = { liftedByUserId: "user_olivia", liftReason: "appeal", at: AT };
      await repository.claimLift({ ...lift, id: earlier, attemptId: "attempt_ahead" });
      await repository.finishLift({ id: earlier, attemptId: "attempt_ahead" });
      const later = `suspension_behind_${run}`;
      await repository.createOpen({ ...base, id: later, suspendedAt: AT });
      await repository.claimLift({ ...lift, id: later, attemptId: "attempt_behind" });
      await repository.finishLift({ id: later, attemptId: "attempt_behind" });

      expect((await repository.findNewest({ userId: skewedUser }))[0]?.id).toBe(later);
      const history = await repository.findForUser({ userId: skewedUser });
      expect(history.map((row) => row.id)).toEqual([later, earlier]);
      const next = `suspension_crashed_${run}`;
      await repository.createOpen({ ...base, id: next, suspendedAt: AT });
      const quietSince = AT.add({ minutes: 3 }).subtract({ minutes: 2 });
      const stuck = await repository.findStuck({ endedBefore: quietSince, limit: 50 });
      expect(stuck.map((row) => row.id)).toContain(next);
      await repository.finishRun({
        id: next,
        status: "active",
        counts: ZERO_COUNTS,
        failedSteps: [],
        needsHuman: [],
        retries: 0,
        at: AT,
      });
      await expect(
        repository.createOpen(
          { ...base, id: `suspension_stale_${run}`, suspendedAt: AT },
          { newestId: earlier },
        ),
      ).resolves.toBe(false);
    });

    /** @scenario "The sweep leaves a run that may still be going alone" */
    it("finds a quiet suspending row, claims its rerun once, and never a fresh or failed one", async () => {
      const stuckUser = `user_stuck_${run}`;
      const failedUser = `user_failed_${run}`;
      written.push(stuckUser, failedUser);
      const id = `suspension_stuck_${run}`;
      const failedId = `suspension_failed_${run}`;
      const base = { reason: "abuse report", actor: ACTOR, wasDeactivated: false };
      await repository.createOpen({
        ...base,
        id,
        userId: stuckUser,
        counts: ZERO_COUNTS,
        suspendedAt: AT,
      });
      await repository.createOpen({
        ...base,
        id: failedId,
        userId: failedUser,
        counts: ZERO_COUNTS,
        suspendedAt: AT,
      });
      const ran = { counts: ZERO_COUNTS, failedSteps: ["virtual_keys"] as const, needsHuman: [] };
      await repository.finishRun({ ...ran, id, status: "suspending", retries: 0, at: AT });
      await repository.finishRun({ ...ran, id: failedId, status: "failed", retries: 5, at: AT });

      const early = AT.add({ seconds: 30 });
      const late = AT.add({ minutes: 3 });
      const mine = (rows: { id: string }[]) =>
        rows.map((row) => row.id).filter((found) => found === id || found === failedId);
      expect(
        mine(
          await repository.findStuck({ endedBefore: early.subtract({ minutes: 2 }), limit: 50 }),
        ),
      ).toEqual([]);
      expect(
        mine(await repository.findStuck({ endedBefore: late.subtract({ minutes: 2 }), limit: 50 })),
      ).toEqual([id]);

      const claim = { id, endedBefore: late.subtract({ minutes: 2 }), at: late };
      await expect(repository.claimRetry(claim)).resolves.toBe(true);
      await expect(repository.claimRetry(claim)).resolves.toBe(false);
      await expect(repository.claimRetry({ ...claim, id: failedId })).resolves.toBe(false);
      expect((await repository.findById({ id }))[0]?.lastRunAt?.toString()).toBe(late.toString());
    });
  });
}

contract({ name: "memory", make: () => MemoryAccountSuspensionRepository.create() });
if (prisma) {
  contract({ name: "Postgres", make: () => PrismaAccountSuspensionRepository.create(prisma) });
  concurrency({ prisma });
}

function concurrency({ prisma }: { prisma: PrismaClient }): void {
  describe("AccountSuspensionRepository on Postgres, two writers at once", () => {
    /** @scenario "Postgres writes one person's suspensions one at a time" */
    it("refuses a signed write when a suspension came and went while it waited", async () => {
      const userId = `user_raced_${randomUUID().slice(0, 8)}`;
      written.push(userId);
      const repository = PrismaAccountSuspensionRepository.create(prisma);
      let waiting: Promise<boolean> | undefined;

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          ${skipTenantCheck({
            // The repository's per-person lock, held here to make the write wait.
            SKIP_TENANT_CHECK: true,
          })}
          SELECT pg_advisory_xact_lock(hashtextextended(${`account-suspension:${userId}`}, 0))`;
        waiting = repository.createOpen(
          {
            id: `suspension_signed_${userId}`,
            userId,
            reason: "abuse report",
            actor: ACTOR,
            wasDeactivated: false,
            counts: ZERO_COUNTS,
            suspendedAt: AT,
          },
          { newestId: null },
        );
        await blockedBy({ holder: tx, prisma });
        await tx.$executeRaw`
          ${skipTenantCheck({
            // One person's suspension, written behind the waiting one.
            SKIP_TENANT_CHECK: true,
          })}
          INSERT INTO "AccountSuspension" ("id", "userId", "status", "reason", "actor", "counts",
            "wasDeactivated", "suspendedAt", "liftedAt", "updatedAt")
          VALUES (${`suspension_between_${userId}`}, ${userId}, 'lifted', 'abuse report',
            ${JSON.stringify(ACTOR)}::jsonb, ${JSON.stringify(ZERO_COUNTS)}::jsonb, false,
            now(), now(), now())`;
      });

      await expect(waiting).resolves.toBe(false);
    });
  });
}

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
