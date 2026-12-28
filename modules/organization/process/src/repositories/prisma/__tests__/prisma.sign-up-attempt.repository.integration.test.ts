/**
 * @vitest-environment node
 * One contract for the sign-up attempt store, run against the memory and Prisma versions: the
 * reuse read, links, erasure by account and by address, the sweep, the digest's reads, review and
 * the company series read. The Prisma table is platform-wide, so the tenancy guard admits it all.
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

import { MemorySignUpAttemptRepository } from "../../memory/memory.sign-up-attempt.repository.ts";
import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../../sign-up-attempt.repository.ts";
import { PrismaSignUpAttemptRepository } from "../prisma.sign-up-attempt.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const START = Temporal.Instant.from("2026-12-04T12:00:00Z");
const namespace = nanoid(8)
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "x");

const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:organization:test:sign-up-attempt-repository"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

afterAll(async () => {
  if (!connection) return;
  try {
    await connection.client.signUpAttempt.deleteMany({
      where: { screeningId: { startsWith: `screening_${namespace}_` } },
    });
  } finally {
    await PrismaShutdownService.create().shutdown(connection);
  }
});

const stores: readonly (readonly [string, SignUpAttemptRepository])[] = [
  ["memory", MemorySignUpAttemptRepository.create()],
  ...(connection
    ? [["prisma", PrismaSignUpAttemptRepository.create(connection.client)] as const]
    : []),
];

describe.each(stores)("SignUpAttemptRepository (%s)", (store, repository) => {
  const scope = `${namespace}_${store}`;
  const row = ({ email, minutes }: { email: string; minutes: number }): SignUpAttemptRow => ({
    screeningId: `screening_${namespace}_${store}_${nanoid(8)}`,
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

  /** @scenario "A repeat screening within 30 minutes reuses the verdict and records nothing new" */
  it("finds the newest attempt for an address at or after the given instant, with its signals", async () => {
    const email = `sam-${scope}@acme.io`;
    const older = row({ email, minutes: 0 });
    const newer = row({ email, minutes: 5 });
    await repository.create({ row: older });
    await repository.create({ row: newer });

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ minutes: 1 }) }),
    ).resolves.toEqual(newer);
    await expect(repository.findLatestSince({ email, since: newer.createdAt })).resolves.toEqual(
      newer,
    );
    await expect(
      repository.findLatestSince({ email, since: START.add({ minutes: 6 }) }),
    ).resolves.toBeNull();
    await expect(
      repository.findLatestSince({ email: `other-${email}`, since: START }),
    ).resolves.toBeNull();
  });

  it("links the account a door wrote, and changes nothing for an unknown screening id", async () => {
    const email = `link-${scope}@acme.io`;
    const stored = row({ email, minutes: 0 });
    await repository.create({ row: stored });

    await repository.linkUser({ screeningId: stored.screeningId, userId: `user_${scope}_sam` });
    await repository.linkUser({ screeningId: `screening_${scope}_unknown`, userId: "user_x" });

    await expect(repository.findLatestSince({ email, since: START })).resolves.toEqual({
      ...stored,
      userId: `user_${scope}_sam`,
    });
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("finds an attempt by its screening id, and nothing for an unknown one", async () => {
    const stored = row({ email: `byid-${scope}@acme.io`, minutes: 0 });
    await repository.create({ row: stored });

    await expect(repository.findById({ screeningId: stored.screeningId })).resolves.toEqual(stored);
    await expect(
      repository.findById({ screeningId: `screening_${scope}_unknown` }),
    ).resolves.toBeNull();
  });

  describe("when company screenings carry a series key", () => {
    const company = ({
      companyName,
      minutes,
      userId,
    }: {
      companyName: string;
      minutes: number;
      userId: string;
    }): SignUpAttemptRow => ({
      ...row({ email: `founder-${scope}-${companyName}@acme.io`, minutes: minutes + 10_000 }),
      door: "company",
      userId: `user_${scope}_${userId}`,
      companyName: `${companyName} ${scope}`,
      companySeriesKey: `acme#${scope}`,
      companyFoldedName: `${companyName}-${scope}`,
    });
    const window = {
      since: START.add({ minutes: 10_005 }),
      before: START.add({ minutes: 10_030 }),
    };

    /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
    it("reads back only the look-alikes inside the window, newest first", async () => {
      await repository.create({ row: company({ companyName: "old", minutes: 0, userId: "a" }) });
      await repository.create({ row: company({ companyName: "first", minutes: 5, userId: "b" }) });
      await repository.create({
        row: company({ companyName: "second", minutes: 20, userId: "c" }),
      });
      await repository.create({ row: company({ companyName: "now", minutes: 30, userId: "d" }) });
      await repository.create({
        row: {
          ...company({ companyName: "other", minutes: 25, userId: "e" }),
          companySeriesKey: `northwind#${scope}`,
        },
      });

      await expect(
        repository.findCompanySeriesNames({
          seriesKey: `acme#${scope}`,
          ...window,
          excludingUserId: null,
          excludingName: null,
          limit: 10,
        }),
      ).resolves.toEqual([`second ${scope}`, `first ${scope}`]);
    });

    /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
    it("leaves out the attempts of the account it is asked for", async () => {
      await repository.create({ row: company({ companyName: "mine", minutes: 10, userId: "f" }) });
      await repository.create({
        row: company({ companyName: "theirs", minutes: 12, userId: "g" }),
      });

      const names = await repository.findCompanySeriesNames({
        seriesKey: `acme#${scope}`,
        ...window,
        excludingUserId: `user_${scope}_f`,
        excludingName: null,
        limit: 10,
      });

      expect(names).toContain(`theirs ${scope}`);
      expect(names).not.toContain(`mine ${scope}`);
    });

    /** @scenario "The series check reads only look-alikes, so a crowded window hides no series" */
    it("applies the limit to look-alikes only, past any number of other companies", async () => {
      const key = `crowd#${scope}`;
      await repository.create({
        row: { ...company({ companyName: "x1", minutes: 6, userId: "h" }), companySeriesKey: key },
      });
      await repository.create({
        row: { ...company({ companyName: "x2", minutes: 7, userId: "i" }), companySeriesKey: key },
      });
      for (const [index, minutes] of [8, 9, 10, 11].entries()) {
        await repository.create({
          row: {
            ...company({ companyName: `crowd${index}`, minutes, userId: `j${index}` }),
            companySeriesKey: `unrelated${index}#${scope}`,
          },
        });
      }

      await expect(
        repository.findCompanySeriesNames({
          seriesKey: key,
          ...window,
          excludingUserId: null,
          excludingName: null,
          limit: 2,
        }),
      ).resolves.toEqual([`x2 ${scope}`, `x1 ${scope}`]);
      await expect(
        repository.findCompanySeriesNames({
          seriesKey: key,
          ...window,
          excludingUserId: null,
          excludingName: null,
          limit: 1,
        }),
      ).resolves.toEqual([`x2 ${scope}`]);
    });

    /** @scenario "The same company name from other founders is not a series" */
    it("leaves out the name it is asked about before the limit, so its copies hide no look-alike", async () => {
      const key = `same#${scope}`;
      const named = ({
        companyName,
        minutes,
        userId,
      }: {
        companyName: string;
        minutes: number;
        userId: string;
      }) => ({
        ...company({ companyName, minutes, userId }),
        companySeriesKey: key,
      });
      await repository.create({ row: named({ companyName: "y1", minutes: 6, userId: "l" }) });
      for (const [index, minutes] of [8, 9, 10].entries()) {
        await repository.create({
          row: named({ companyName: "y2", minutes, userId: `m${index}` }),
        });
      }

      await expect(
        repository.findCompanySeriesNames({
          seriesKey: key,
          ...window,
          excludingUserId: null,
          excludingName: `y2-${scope}`,
          limit: 1,
        }),
      ).resolves.toEqual([`y1 ${scope}`]);
    });

    describe("when the series is counted for the card", () => {
      const key = `count#${scope}`;
      const inSeries = (input: { companyName: string; minutes: number; userId: string }) => ({
        ...company(input),
        companySeriesKey: key,
      });
      const count = ({
        excludingUserId,
        excludingName,
      }: {
        excludingUserId: string | null;
        excludingName: string | null;
      }) =>
        repository.countCompanySeries({
          seriesKey: key,
          ...window,
          excludingUserId,
          excludingName,
        });

      /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
      it("counts a row with no account or folded name past both exclusions, both on since in, one on before out", async () => {
        const { companyFoldedName: _dropped, ...unnamed } = inSeries({
          companyName: "anon",
          minutes: 10,
          userId: "n",
        });
        await repository.create({ row: { ...unnamed, userId: null } });
        await repository.create({
          row: inSeries({ companyName: "kept", minutes: 12, userId: "p" }),
        });
        await repository.create({
          row: inSeries({ companyName: "self", minutes: 13, userId: "q" }),
        });
        await repository.create({
          row: inSeries({ companyName: "same", minutes: 14, userId: "r" }),
        });
        await repository.create({
          row: inSeries({ companyName: "edge", minutes: 5, userId: "s" }),
        });
        await repository.create({
          row: inSeries({ companyName: "edge2", minutes: 5, userId: "s2" }),
        });
        await repository.create({
          row: inSeries({ companyName: "late", minutes: 30, userId: "t" }),
        });

        await expect(count({ excludingUserId: null, excludingName: null })).resolves.toBe(6);
        await expect(
          count({ excludingUserId: `user_${scope}_q`, excludingName: `same-${scope}` }),
        ).resolves.toBe(4);
      });
    });

    it("never reuses a company screening for a sign-up of the same address", async () => {
      const stored = company({ companyName: "reuse", minutes: 40, userId: "k" });
      await repository.create({ row: stored });

      await expect(
        repository.findLatestSince({ email: stored.email, since: START }),
      ).resolves.toBeNull();
      await expect(repository.findById({ screeningId: stored.screeningId })).resolves.toEqual(
        stored,
      );
    });

    /** @scenario "A company renamed to a name its founder had screened within 30 minutes reuses that screening" */
    it("finds one founder's screenings of one folded name inside the window, newest first", async () => {
      const older = company({ companyName: "fold", minutes: 50, userId: "renamer" });
      const newer = company({ companyName: "fold", minutes: 55, userId: "renamer" });
      const tooOld = company({ companyName: "fold", minutes: 40, userId: "renamer" });
      const otherFounder = company({ companyName: "fold", minutes: 56, userId: "another" });
      const otherName = company({ companyName: "unfold", minutes: 57, userId: "renamer" });
      for (const stored of [tooOld, older, newer, otherFounder, otherName]) {
        await repository.create({ row: stored });
      }

      await expect(
        repository.findCompanyScreeningsSince({
          userId: `user_${scope}_renamer`,
          foldedName: `fold-${scope}`,
          since: START.add({ minutes: 10_045 }),
          limit: 5,
        }),
      ).resolves.toEqual([newer, older]);
    });
  });

  /** @scenario "Erasing an account deletes its attempts and every attempt for its address" */
  it("deletes an account's attempts and every attempt for its address, and no other", async () => {
    const email = `erase-${scope}@acme.io`;
    const other = `keep-${scope}@acme.io`;
    const linked = row({ email, minutes: 0 });
    await repository.create({ row: linked });
    await repository.create({ row: row({ email, minutes: -120 }) });
    await repository.create({ row: row({ email: other, minutes: 0 }) });
    await repository.linkUser({ screeningId: linked.screeningId, userId: `user_${scope}_erased` });

    await expect(repository.deleteForUser({ userId: `user_${scope}_erased` })).resolves.toBe(2);

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ hours: 3 }) }),
    ).resolves.toBeNull();
    await expect(
      repository.findLatestSince({ email: other, since: START }),
    ).resolves.not.toBeNull();
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("deletes every attempt for an address, linked or not, and no other", async () => {
    const email = `address-${scope}@acme.io`;
    const other = `kept-${scope}@acme.io`;
    const linked = { ...row({ email, minutes: 0 }), userId: `user_${scope}_linked` };
    await repository.create({ row: linked });
    await repository.create({ row: row({ email, minutes: -30 }) });
    await repository.create({ row: row({ email: other, minutes: 0 }) });

    await expect(repository.deleteForEmail({ email })).resolves.toBe(2);

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ hours: 1 }) }),
    ).resolves.toBeNull();
    await expect(
      repository.findLatestSince({ email: other, since: START }),
    ).resolves.not.toBeNull();
  });

  /** @scenario "The daily sweep deletes attempts older than 90 days" */
  it("deletes only the attempts created before the cut", async () => {
    const email = `sweep-${scope}@acme.io`;
    await repository.create({ row: row({ email, minutes: -60 * 24 * 365 * 30 }) });
    await repository.create({ row: row({ email, minutes: 0 }) });

    await expect(
      repository.deleteCreatedBefore({ before: START.subtract({ hours: 24 * 365 * 29 }) }),
    ).resolves.toBeGreaterThanOrEqual(1);

    await expect(
      repository.findLatestSince({ email, since: START.subtract({ hours: 24 * 365 * 31 }) }),
    ).resolves.toMatchObject({ createdAt: START });
  });

  /** @scenario "Accept clears the review and records an accepted fact with ids only" */
  it("answers each account's newest attempt, lists its open reviews oldest first, and settles one", async () => {
    const userId = `user_review_${scope}`;
    const newer = { ...row({ email: `new-${scope}@acme.io`, minutes: 5 }), userId };
    const older = { ...row({ email: `old-${scope}@acme.io`, minutes: 0 }), userId };
    await repository.create({ row: newer });
    await repository.create({ row: older });

    await expect(
      repository.findLatestForUsers({ userIds: [userId, `user_none_${scope}`] }),
    ).resolves.toEqual([{ row: newer, review: null }]);
    expect(
      (await repository.findOpenReviewsForUser({ userId })).map((stored) => stored.screeningId),
    ).toEqual([older.screeningId, newer.screeningId]);

    await repository.settleReview({ screeningId: newer.screeningId, review: "accepted" });

    await expect(repository.findLatestForUsers({ userIds: [userId] })).resolves.toEqual([
      { row: { ...newer, underReview: false }, review: "accepted" },
    ]);
    expect(
      (await repository.findOpenReviewsForUser({ userId })).map((stored) => stored.screeningId),
    ).toEqual([older.screeningId]);
  });

  /** @scenario "An unlinked screening holds its account past the reuse window" */
  it("finds recent attempts and, older, only an allowed one or an unlinked one staff left open", async () => {
    const email = `awaiting-${scope}@acme.io`;
    const at = (minutes: number, change: Partial<SignUpAttemptRow> = {}): SignUpAttemptRow => ({
      ...row({ email, minutes }),
      ...change,
    });
    const recentLinked = at(5, { decision: "refuse", userId: `user_${scope}_recent` });
    const oldUnlinked = at(-60);
    const oldAllowed = at(-90, {
      decision: "allow",
      underReview: false,
      userId: `user_${scope}_a`,
    });
    const oldLinked = at(-120, { userId: `user_${scope}_linked` });
    const oldSettled = at(-150);
    const recentCompany = at(10, { door: "company" });
    const elsewhere = row({ email: `other-${email}`, minutes: 5 });
    for (const stored of [recentLinked, oldUnlinked, oldAllowed, oldLinked, oldSettled]) {
      await repository.create({ row: stored });
    }
    await repository.create({ row: recentCompany });
    await repository.create({ row: elsewhere });
    await repository.settleReview({ screeningId: oldSettled.screeningId, review: "accepted" });

    const found = await repository.findAwaitingCandidates({ emails: [email], since: START });

    expect(found.map(({ screeningId }) => screeningId).toSorted()).toEqual(
      [recentLinked, oldUnlinked, oldAllowed].map(({ screeningId }) => screeningId).toSorted(),
    );
  });

  /** @scenario "Where the decision model gave no answer, the other layers decide at the runner doors" */
  it("keeps the other layers' verdict beside a model that gave none, for the runner gate", async () => {
    const userId = `user_runner_${scope}`;
    const outage = {
      ...row({ email: `outage-${scope}@acme.io`, minutes: 0 }),
      userId,
      runnerDecision: "allow" as const,
    };
    await repository.create({ row: outage });

    await expect(repository.findOpenReviewsForUser({ userId })).resolves.toEqual([outage]);
  });
});

describe.skipIf(!connection)("PrismaSignUpAttemptRepository", () => {
  it("reads a row a newer release wrote, leaving out a signal this release does not know", async () => {
    const repository = PrismaSignUpAttemptRepository.create(connection!.client);
    const email = `newer-${namespace}@acme.io`;
    const createdAt = new Date(START.epochMilliseconds);
    const screeningId = `screening_${namespace}_newer`;
    await connection!.client.signUpAttempt.create({
      data: {
        screeningId,
        email,
        name: "Sam Jones",
        door: "social",
        decision: "unsure",
        decidedBy: "model",
        signalIds: ["look_alike_burst", "random_address"],
        underReview: true,
        userId: null,
        createdAt,
      },
    });

    const found = await repository.findLatestSince({ email, since: START });

    expect(found?.screeningId).toBe(screeningId);
    expect(found?.signalIds).toEqual(["random_address"]);
  });
});
