/**
 * @vitest-environment node
 * One contract for the account review store, run against the memory and Prisma versions: the
 * first screening wins, a later hold never reopens an accepted row, settling accepts a row that
 * waits or never waited, and erasing deletes the account's.
 * @see specs/auth/sign-up-screening.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { raceOnOneRow } from "@langwatch/test-harness/row-lock-race";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { MemorySignUpReviewRepository } from "../../memory/memory.sign-up-review.repository.ts";
import type { SignUpReviewRepository, SignUpReviewRow } from "../../sign-up-review.repository.ts";
import { PrismaSignUpReviewRepository } from "../prisma.sign-up-review.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const START = Temporal.Instant.from("2026-12-04T12:00:00Z");
const namespace = nanoid(8)
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "x");

const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:organization:test:sign-up-review-repository"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

afterAll(async () => {
  if (!connection) return;
  try {
    await connection.client.signUpReview.deleteMany({
      where: { userId: { startsWith: `user_${namespace}_` } },
    });
  } finally {
    await PrismaShutdownService.create().shutdown(connection);
  }
});

const stores: readonly (readonly [string, SignUpReviewRepository])[] = [
  ["memory", MemorySignUpReviewRepository.create()],
  ...(connection
    ? [["prisma", PrismaSignUpReviewRepository.create(connection.client)] as const]
    : []),
];

describe.skipIf(!connection)("when two decisions on one account land at the same moment", () => {
  const at = START.add({ minutes: 5 });

  /** @scenario "Two decisions on one account at the same moment: the second is refused" */
  it.each(["settle", "hold"] as const)(
    "accepts the account once and refuses a %s that waited on it",
    async (late) => {
      if (!connection) throw new Error("expected the test database");
      const prisma = connection.client;
      const userId = `user_${namespace}_race_${late}`;
      await PrismaSignUpReviewRepository.create(prisma).recordIfAbsent({
        row: {
          userId,
          screeningId: "screening_first",
          decision: "unsure",
          underReview: false,
          settledAt: null,
          createdAt: START,
        },
      });

      const decisions = await raceOnOneRow({
        prisma,
        table: "SignUpReview",
        first: (tx) => PrismaSignUpReviewRepository.create(tx).settle({ userId, at }),
        second: (tx) => {
          const reviews = PrismaSignUpReviewRepository.create(tx);
          return late === "settle"
            ? reviews.settle({ userId, at: at.add({ minutes: 1 }) })
            : reviews.holdForReview({ userId, screeningId: "screening_late", decision: "unsure" });
        },
      });

      expect(decisions).toEqual({ first: true, second: false });
      await expect(PrismaSignUpReviewRepository.create(prisma).find({ userId })).resolves.toEqual(
        expect.objectContaining({
          underReview: false,
          settledAt: at,
          screeningId: "screening_first",
        }),
      );
    },
  );
});

describe.each(stores)("SignUpReviewRepository (%s)", (name, store) => {
  const user = (label: string) => `user_${namespace}_${name}_${label}`;
  const review = ({
    userId,
    underReview = true,
  }: {
    userId: string;
    underReview?: boolean;
  }): SignUpReviewRow => ({
    userId,
    screeningId: `screening_${nanoid(8)}`,
    decision: "unsure",
    underReview,
    settledAt: null,
    createdAt: START,
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("keeps the first screening stored for an account and ignores a later one", async () => {
    const userId = user("first");
    const first = review({ userId });
    await store.recordIfAbsent({ row: first });
    await store.recordIfAbsent({ row: review({ userId, underReview: false }) });

    await expect(store.find({ userId })).resolves.toEqual(first);
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("settles a waiting review or one that never waited, keeps the first time, and says so", async () => {
    const waiting = user("waiting");
    const clear = user("clear");
    await store.recordIfAbsent({ row: review({ userId: waiting }) });
    await store.recordIfAbsent({ row: review({ userId: clear, underReview: false }) });
    const at = START.add({ minutes: 5 });

    await expect(store.settle({ userId: waiting, at })).resolves.toBe(true);
    await expect(store.settle({ userId: waiting, at: at.add({ minutes: 1 }) })).resolves.toBe(
      false,
    );
    await expect(store.settle({ userId: clear, at })).resolves.toBe(true);
    await expect(store.settle({ userId: user("none"), at })).resolves.toBe(false);

    for (const userId of [waiting, clear]) {
      await expect(store.find({ userId })).resolves.toMatchObject({
        underReview: false,
        settledAt: at,
      });
    }
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("puts a review that never waited under review, and leaves a waiting or accepted one", async () => {
    const free = user("hold_free");
    const accepted = user("hold_accepted");
    await store.recordIfAbsent({ row: review({ userId: free, underReview: false }) });
    await store.recordIfAbsent({ row: review({ userId: accepted }) });
    await store.settle({ userId: accepted, at: START.add({ minutes: 1 }) });
    const hold = (userId: string) =>
      store.holdForReview({ userId, screeningId: "screening_company", decision: "unsure" });

    await expect(hold(free)).resolves.toBe(true);
    await expect(hold(free)).resolves.toBe(false);
    await expect(hold(accepted)).resolves.toBe(false);
    await expect(hold(user("hold_none"))).resolves.toBe(false);

    await expect(store.find({ userId: free })).resolves.toMatchObject({
      underReview: true,
      screeningId: "screening_company",
      settledAt: null,
    });
    await expect(store.find({ userId: accepted })).resolves.toMatchObject({ underReview: false });
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("lists the named accounts' reviews and leaves out an account with none", async () => {
    const one = review({ userId: user("page_one") });
    const two = review({ userId: user("page_two") });
    await store.recordIfAbsent({ row: one });
    await store.recordIfAbsent({ row: two });

    const found = await store.findForUsers({
      userIds: [one.userId, two.userId, user("page_none")],
    });

    expect(found.toSorted((a, b) => a.userId.localeCompare(b.userId))).toEqual(
      [one, two].toSorted((a, b) => a.userId.localeCompare(b.userId)),
    );
    await expect(store.findForUsers({ userIds: [] })).resolves.toEqual([]);
  });

  /** @scenario "The review and attempt stores keep the hold's promises on Postgres" */
  it("deletes the account's review and no other", async () => {
    const erased = review({ userId: user("erased") });
    const kept = review({ userId: user("kept") });
    await store.recordIfAbsent({ row: erased });
    await store.recordIfAbsent({ row: kept });

    await store.deleteForUser({ userId: erased.userId });

    await expect(store.find({ userId: erased.userId })).resolves.toBeNull();
    await expect(store.find({ userId: kept.userId })).resolves.toEqual(kept);
  });
});
