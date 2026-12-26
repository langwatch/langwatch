/**
 * @vitest-environment node
 *
 * The side-effect-free read of who waits on review, and what Accept says of it (ADR-223).
 * @see specs/auth/sign-up-screening.feature
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PrismaSignUpReviewRepository } from "../../repositories/prisma/prisma.sign-up-review.repository.ts";
import { SIGN_UP_REVIEW_HOLD_FAILURE } from "../../rules/sign-up-review-hold.rules.ts";
import { holdWorld, type HoldWorld } from "./support/sign-up-review-hold-world.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

const HELD = "xkqzvbtw@gmail.com";

describe("SignUpReviewHoldService.findHeld()", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  describe("given enforce", () => {
    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names the held account and not the allowed or accepted one", async () => {
      await w.signUp({ email: HELD, userId: "user_held" });
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      const userIds = ["user_held", "user_allowed"];

      await expect(w.hold().findHeld({ userIds })).resolves.toEqual(["user_held"]);
      await w.accept({ userId: "user_held" });
      await expect(w.hold().findHeld({ userIds })).resolves.toEqual([]);
    });

    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names an account whose door has not linked its screening yet", async () => {
      await w.screening().screen({ email: HELD, door: "email" });
      w.accounts.set("user_new", { id: "user_new", email: HELD, name: null });

      await expect(w.hold().findHeld({ userIds: ["user_new"] })).resolves.toEqual(["user_new"]);
      expect(w.reviews.rows.size).toBe(0);
    });

    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names nobody with no verdict, and screens nobody", async () => {
      w.accounts.set("user_old", { id: "user_old", email: HELD, name: null });

      await expect(w.hold().findHeld({ userIds: ["user_old"] })).resolves.toEqual([]);
      expect(w.screened).toEqual([]);
    });

    /** @scenario "A failed read of who waits on review fails for its caller to retry" */
    it("fails, reported once, when the read fails", async () => {
      const hold = w.hold({ store: w.failingReviews() });

      await expect(hold.findHeld({ userIds: ["user_held"] })).rejects.toThrow("unreachable");
      expect(w.reported).toHaveLength(1);
    });

    /** @scenario "A failed read of who waits on review fails for its caller to retry" */
    it("fails, reported once, when a waiting account's paid seat cannot be read", async () => {
      await w.signUp({ email: HELD, userId: "user_held" });
      w.member({ userId: "user_held", organizationId: "org_paid" });
      w.paidOrganizations = new (class extends Set<string> {
        override has(): boolean {
          throw new Error("plans are unreachable");
        }
      })();

      await expect(w.hold().findHeld({ userIds: ["user_held"] })).rejects.toThrow(
        "plans are unreachable",
      );
      expect(w.reported).toHaveLength(1);
    });

    /** @scenario "A failed read of who waits on review fails for its caller to retry" */
    it("reports a failed read by its kind alone, at the read and at a gated door", async () => {
      const hold = w.hold({ store: w.failingReviews() });

      await expect(hold.findHeld({ userIds: ["user_held"] })).rejects.toThrow("unreachable");
      await expect(hold.isUnderReview({ userId: "user_held" })).resolves.toBe(false);

      expect(w.reported).toHaveLength(2);
      for (const reported of w.reported as Error[]) {
        expect(reported).toMatchObject({ name: "Error", message: SIGN_UP_REVIEW_HOLD_FAILURE });
        expect(reported.cause).toBeUndefined();
        expect(reported.stack).not.toContain("the review store is unreachable");
      }
    });

    /** @scenario "A failed read of who waits on review fails for its caller to retry" */
    it("reports an unreachable Postgres by its error class, never the database's message", async () => {
      const hold = w.hold({ store: PrismaSignUpReviewRepository.create(unreachableDatabase()) });

      const raw: unknown = await hold.findHeld({ userIds: ["user_held"] }).catch((e: unknown) => e);

      expect(raw).toBeInstanceOf(Error);
      const failure = raw as Error;
      expect(w.reported).toHaveLength(1);
      const [reported] = w.reported as Error[];
      expect(reported).toMatchObject({
        name: failure.constructor.name,
        message: SIGN_UP_REVIEW_HOLD_FAILURE,
      });
      expect(reported?.cause).toBeUndefined();
      expect(`${reported?.message} ${reported?.stack}`).not.toContain(failure.message);
      expect(`${reported?.message} ${reported?.stack}`).not.toContain("127.0.0.1");
    }, 15_000);
  });

  describe("given watch or off", () => {
    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it.each(["watch", "off"] as const)("names nobody in %s", async (mode) => {
      await w.signUp({ email: HELD, userId: "user_held" });

      await expect(w.hold({ mode }).findHeld({ userIds: ["user_held"] })).resolves.toEqual([]);
    });
  });

  describe("when staff accept", () => {
    /** @scenario "Accept clears the review and records an accepted fact with ids only" */
    it("says nothing on the fact about the hold", async () => {
      await w.signUp({ email: HELD, userId: "user_held" });

      await w.accept({ userId: "user_held" });

      expect(Object.keys(w.accepted[0]!).toSorted()).not.toContain("wasHeld");
    });
  });

  describe("given a batch of 100 accounts with no review", () => {
    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("reads by list, three reads in all", async () => {
      await w.screening().screen({ email: HELD, door: "email" });
      const userIds = Array.from({ length: 100 }, (_, index) => `user_${index}`);
      for (const id of userIds) {
        w.accounts.set(id, { id, email: id === "user_7" ? HELD : `${id}@acme.io`, name: null });
      }
      const reads = [
        vi.spyOn(w.reviews, "find"),
        vi.spyOn(w.reviews, "findForUsers"),
        vi.spyOn(w.attempts, "findLatestSince"),
        vi.spyOn(w.attempts, "findAwaitingCandidates"),
      ];
      const before = w.accountReads;

      await expect(w.hold().findHeld({ userIds })).resolves.toEqual(["user_7"]);

      const queries = reads.reduce((sum, read) => sum + read.mock.calls.length, 0);
      expect(queries + w.accountReads - before).toBe(3);
    });
  });

  describe("given the door could not link the screening to the account", () => {
    /** @scenario "An unlinked screening holds its account past the reuse window" */
    it("still names the account a day later", async () => {
      await w.screening().screen({ email: HELD, door: "email" });
      w.accounts.set("user_new", { id: "user_new", email: HELD, name: null });
      w.clock = w.clock.add({ hours: 24 });

      await expect(w.hold().findHeld({ userIds: ["user_new"] })).resolves.toEqual(["user_new"]);
    });
  });

  describe("given a newer allowed attempt the door could not link", () => {
    /** @scenario "An allowed attempt settles an older unlinked one for the address" */
    it("does not name the account past the reuse window", async () => {
      await w.screening().screen({ email: HELD, door: "email" });
      w.clock = w.clock.add({ minutes: 1 });
      await w.attempts.create({
        row: {
          screeningId: "scr_allowed",
          email: HELD,
          name: null,
          door: "email",
          decision: "allow",
          decidedBy: "let_in",
          signalIds: [],
          underReview: false,
          userId: null,
          createdAt: w.clock,
        },
      });
      w.accounts.set("user_new", { id: "user_new", email: HELD, name: null });
      w.clock = w.clock.add({ hours: 24 });

      await expect(w.hold().findHeld({ userIds: ["user_new"] })).resolves.toEqual([]);
    });
  });
});
