/**
 * @vitest-environment node
 * The sign-up attempt store through the real Prisma client and tenancy guard: the table is
 * platform-wide, so the guard has to admit every statement without a tenant.
 * @see specs/auth/sign-up-screening.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import type { SignUpAttemptRow } from "../../sign-up-attempt.repository.ts";
import { PrismaSignUpAttemptRepository } from "../prisma.sign-up-attempt.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const START = Temporal.Instant.from("2026-12-04T12:00:00Z");

describe.skipIf(!DB_URL)("PrismaSignUpAttemptRepository", () => {
  const namespace = nanoid(8)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "x");
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:sign-up-attempt-repository"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const repository = PrismaSignUpAttemptRepository.create(connection.client);

  const row = ({ email, minutes }: { email: string; minutes: number }): SignUpAttemptRow => ({
    screeningId: `screening_${namespace}_${nanoid(8)}`,
    email,
    name: "Sam Jones",
    door: "social",
    decision: "unsure",
    decidedBy: "model",
    signalIds: ["random_address", "numbered_suffix"],
    underReview: true,
    userId: null,
    createdAt: START.add({ minutes }),
  });

  afterAll(async () => {
    try {
      await connection.client.signUpAttempt.deleteMany({
        where: { screeningId: { startsWith: `screening_${namespace}_` } },
      });
    } finally {
      await PrismaShutdownService.create().shutdown(connection);
    }
  });

  /** @scenario "A repeat screening within 30 minutes reuses the verdict and records nothing new" */
  it("finds the newest attempt for an address at or after the given instant, with its signals", async () => {
    const email = `sam-${namespace}@acme.io`;
    const older = row({ email, minutes: 0 });
    const newer = row({ email, minutes: 5 });
    await repository.create({ row: older });
    await repository.create({ row: newer });

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ minutes: 1 }) }),
    ).resolves.toEqual(newer);
    await expect(
      repository.findLatestSince({ email, since: START.add({ minutes: 6 }) }),
    ).resolves.toBeNull();
    await expect(
      repository.findLatestSince({ email: `other-${email}`, since: START }),
    ).resolves.toBeNull();
  });

  it("reads a row a newer release wrote, leaving out a signal this release does not know", async () => {
    const email = `newer-${namespace}@acme.io`;
    const stored = row({ email, minutes: 0 });
    await connection.client.signUpAttempt.create({
      data: {
        ...stored,
        signalIds: ["look_alike_burst", "random_address"],
        createdAt: new Date(stored.createdAt.epochMilliseconds),
      },
    });

    const found = await repository.findLatestSince({ email, since: START });

    expect(found?.screeningId).toBe(stored.screeningId);
    expect(found?.signalIds).toEqual(["random_address"]);
  });

  it("links the account a door wrote, and changes nothing for an unknown screening id", async () => {
    const email = `link-${namespace}@acme.io`;
    const stored = row({ email, minutes: 0 });
    await repository.create({ row: stored });

    await repository.linkUser({ screeningId: stored.screeningId, userId: "user_sam" });
    await repository.linkUser({ screeningId: `screening_${namespace}_unknown`, userId: "user_x" });

    await expect(repository.findLatestSince({ email, since: START })).resolves.toEqual({
      ...stored,
      userId: "user_sam",
    });
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("reads company names back from company screenings inside the window only, newest first", async () => {
    const company = ({ companyName, minutes }: { companyName: string; minutes: number }) => ({
      ...row({ email: `founder-${namespace}-${companyName}@acme.io`, minutes: minutes + 10_000 }),
      door: "company" as const,
      companyName: `${namespace}-${companyName}`,
    });
    await repository.create({ row: company({ companyName: "old", minutes: 0 }) });
    await repository.create({ row: company({ companyName: "first", minutes: 10 }) });
    await repository.create({ row: company({ companyName: "second", minutes: 20 }) });
    await repository.create({ row: company({ companyName: "now", minutes: 30 }) });
    const sameAddress = company({ companyName: "reuse", minutes: 40 });
    await repository.create({ row: sameAddress });

    const names = await repository.findRecentCompanyNames({
      since: START.add({ minutes: 10_005 }),
      before: START.add({ minutes: 10_030 }),
      limit: 1_000,
    });

    expect(names.filter((name) => name.startsWith(namespace))).toEqual([
      `${namespace}-second`,
      `${namespace}-first`,
    ]);
    await expect(
      repository.findLatestSince({ email: sameAddress.email, since: START }),
    ).resolves.toBeNull();
    await expect(repository.findById({ screeningId: sameAddress.screeningId })).resolves.toEqual(
      sameAddress,
    );
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("finds an attempt by its screening id, and nothing for an unknown one", async () => {
    const stored = row({ email: `byid-${namespace}@acme.io`, minutes: 0 });
    await repository.create({ row: stored });

    await expect(repository.findById({ screeningId: stored.screeningId })).resolves.toEqual(stored);
    await expect(
      repository.findById({ screeningId: `screening_${namespace}_unknown` }),
    ).resolves.toBeNull();
  });

  /** @scenario "Erasing an account deletes its attempts and every attempt for its address" */
  it("deletes an account's attempts and every attempt for its address, and no other", async () => {
    const email = `erase-${namespace}@acme.io`;
    const other = `keep-${namespace}@acme.io`;
    const linked = row({ email, minutes: 0 });
    await repository.create({ row: linked });
    await repository.create({ row: row({ email, minutes: -120 }) });
    await repository.create({ row: row({ email: other, minutes: 0 }) });
    await repository.linkUser({ screeningId: linked.screeningId, userId: `user_${namespace}` });

    await expect(repository.deleteForUser({ userId: `user_${namespace}` })).resolves.toBe(2);

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ hours: 3 }) }),
    ).resolves.toBeNull();
    await expect(
      repository.findLatestSince({ email: other, since: START }),
    ).resolves.not.toBeNull();
  });

  /** @scenario "The daily sweep deletes attempts older than 90 days" */
  it("deletes only the attempts created before the cut", async () => {
    const email = `sweep-${namespace}@acme.io`;
    await repository.create({ row: row({ email, minutes: -60 * 24 * 365 * 30 }) });
    await repository.create({ row: row({ email, minutes: 0 }) });

    await expect(
      repository.deleteCreatedBefore({ before: START.subtract({ hours: 24 * 365 * 29 }) }),
    ).resolves.toBeGreaterThanOrEqual(1);

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ hours: 24 * 365 * 31 }) }),
    ).resolves.toMatchObject({ createdAt: START });
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts refusals in a window, both ends included, and lists the held ones oldest first", async () => {
    const at = Temporal.Instant.from("2031-01-01T00:00:00Z").add({
      seconds: Math.floor(Math.random() * 1e6),
    });
    const refusal = (seconds: number): SignUpAttemptRow => ({
      ...row({ email: `flood-${namespace}-${seconds}@acme.io`, minutes: 0 }),
      decision: "refuse",
      underReview: false,
      createdAt: at.add({ seconds }),
    });
    const [first, second, third] = [refusal(0), refusal(60), refusal(120)];
    for (const stored of [first!, second!, third!]) await repository.create({ row: stored });

    await expect(
      repository.countDecidedBetween({ decision: "refuse", from: at, to: at.add({ seconds: 60 }) }),
    ).resolves.toBe(2);

    await repository.recordAnnouncement({
      screeningIds: [third!.screeningId, second!.screeningId],
      announcement: "held",
    });
    const held = (await repository.findHeld({ limit: 1_000 })).filter((stored) =>
      stored.screeningId.startsWith(`screening_${namespace}_`),
    );
    expect(held.map((stored) => stored.screeningId)).toEqual([
      second!.screeningId,
      third!.screeningId,
    ]);
    await repository.recordAnnouncement({
      screeningIds: [second!.screeningId],
      announcement: "digest",
    });
    await expect(repository.findState({ screeningId: second!.screeningId })).resolves.toMatchObject(
      {
        announcement: "digest",
        review: null,
      },
    );
    await expect(repository.findState({ screeningId: first!.screeningId })).resolves.toMatchObject({
      announcement: null,
    });
  });

  /** @scenario "Accept clears the review and records an accepted fact with ids only" */
  it("answers each account's newest attempt, lists its open reviews, and settles one", async () => {
    const userId = `user_review_${namespace}`;
    const older = { ...row({ email: `old-${namespace}@acme.io`, minutes: 0 }), userId };
    const newer = { ...row({ email: `new-${namespace}@acme.io`, minutes: 5 }), userId };
    await repository.create({ row: older });
    await repository.create({ row: newer });

    await expect(
      repository.findLatestForUsers({ userIds: [userId, `user_none_${namespace}`] }),
    ).resolves.toEqual([{ row: newer, announcement: null, review: null }]);
    expect(
      (await repository.findOpenReviewsForUser({ userId })).map((stored) => stored.screeningId),
    ).toEqual([older.screeningId, newer.screeningId]);

    await repository.settleReview({ screeningId: newer.screeningId, review: "accepted" });

    await expect(repository.findLatestForUsers({ userIds: [userId] })).resolves.toEqual([
      { row: { ...newer, underReview: false }, announcement: null, review: "accepted" },
    ]);
    expect(
      (await repository.findOpenReviewsForUser({ userId })).map((stored) => stored.screeningId),
    ).toEqual([older.screeningId]);
  });
});
