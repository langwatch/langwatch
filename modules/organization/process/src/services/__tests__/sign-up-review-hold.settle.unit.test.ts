/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * What lifts or keeps the review hold (ADR-223 decision 3): staff's accept, a paid seat, a review
 * store that fails, and erasure.
 */
import { signUpScreeningAcceptedEventDataSchema } from "@langwatch/organization-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { PrismaSignUpReviewRepository } from "../../repositories/prisma/prisma.sign-up-review.repository.ts";
import type { SignUpAttemptRow } from "../../repositories/sign-up-attempt.repository.ts";
import { holdWorld, START, type HoldWorld } from "./support/sign-up-review-hold-world.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

describe("SignUpReviewHoldService", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  /** An attempt for Sam's address the door never linked: unsure and under review unless told. */
  const unlinkedAttempt = (row: Partial<SignUpAttemptRow> = {}) =>
    w.attempts.create({
      row: {
        screeningId: "scr_unlinked",
        email: "sam.jones@acme.io",
        name: null,
        door: "email",
        decision: "unsure",
        decidedBy: "score",
        signalIds: [],
        underReview: true,
        userId: null,
        createdAt: START,
        ...row,
      },
    });

  describe("when an operator accepts the account", () => {
    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("clears the hold, records the accepted fact once, and a repeat changes nothing", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.clock = START.add({ minutes: 5 });

      await expect(w.accept({ userId: "user_unsure" })).resolves.toEqual({ accepted: 1 });
      await expect(w.accept({ userId: "user_unsure" })).resolves.toEqual({ accepted: 0 });

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toEqual(w.clock);
      expect(w.accepted).toHaveLength(1);
      const { tenantId, ...fact } = w.accepted[0]!;
      expect(tenantId).toBe("platform");
      expect(Object.keys(signUpScreeningAcceptedEventDataSchema.parse(fact)).toSorted()).toEqual([
        "occurredAt",
        "operatorId",
        "screeningId",
        "userId",
      ]);
      expect(fact).toEqual({
        screeningId: "screening_1",
        userId: "user_unsure",
        operatorId: "user_ops",
        occurredAt: w.clock.epochMilliseconds,
      });
    });

    /** @scenario "An allow that frees an unlinked screening's hold records its accepted fact" */
    it("records the unlinked screening accepted when a later allow frees the account", async () => {
      await unlinkedAttempt({ signalIds: ["random_address"] });
      w.accounts.set("user_sam", { id: "user_sam", email: "sam.jones@acme.io", name: null });
      await expect(w.hold().findHeld({ userIds: ["user_sam"] })).resolves.toEqual(["user_sam"]);
      w.clock = START.add({ minutes: 31 });

      // The first gated door screens it again, past the reuse window, and the screening allows.
      await expect(w.hold().isUnderReview({ userId: "user_sam" })).resolves.toBe(false);

      expect(w.accepted).toEqual([
        {
          tenantId: "platform",
          screeningId: "scr_unlinked",
          userId: "user_sam",
          operatorId: "sign_up_screening",
          occurredAt: w.clock.epochMilliseconds,
        },
      ]);
      await expect(w.hold().findHeld({ userIds: ["user_sam"] })).resolves.toEqual([]);
    });

    /** @scenario "An unlinked allow that frees an older unlinked screening's hold records its accepted fact once the account is screened" */
    it("records the older screening accepted at the first gated door, after an unlinked allow freed the account", async () => {
      await unlinkedAttempt();
      w.accounts.set("user_sam", { id: "user_sam", email: "sam.jones@acme.io", name: null });
      // Another sign-up for the address, allowed and written before any account was known.
      await unlinkedAttempt({
        screeningId: "scr_allow",
        decision: "allow",
        underReview: false,
        createdAt: START.add({ minutes: 10 }),
      });
      w.clock = START.add({ minutes: 11 });
      await expect(w.hold().findHeld({ userIds: ["user_sam"] })).resolves.toEqual([]);
      expect(w.accepted).toEqual([]);
      w.clock = START.add({ minutes: 45 });

      await expect(w.hold().isUnderReview({ userId: "user_sam" })).resolves.toBe(false);

      expect(w.accepted).toEqual([
        {
          tenantId: "platform",
          screeningId: "scr_unlinked",
          userId: "user_sam",
          operatorId: "sign_up_screening",
          occurredAt: w.clock.epochMilliseconds,
        },
      ]);
    });

    it("accepts nothing for an account with no review", async () => {
      await expect(w.accept({ userId: "user_unknown" })).resolves.toEqual({ accepted: 0 });
      expect(w.accepted).toEqual([]);
    });

    /** @scenario "Accept lifts the review hold, even when the attempt was already swept" */
    it("clears a hold whose attempt was already swept, with its accepted fact", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.clock = START.add({ hours: 91 * 24 });
      await expect(w.screening().sweep()).resolves.toBe(1);
      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);

      await expect(w.accept({ userId: "user_unsure" })).resolves.toEqual({ accepted: 1 });

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(w.accepted.map((fact) => fact.screeningId)).toEqual(["screening_1"]);
    });

    /** @scenario "The hold outlives the 90-day attempt sweep" */
    it("keeps the accepted account free after its attempt is swept, with no new screening", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      await w.accept({ userId: "user_unsure" });
      w.clock = START.add({ hours: 91 * 24 });
      const readsAtSignUp = w.accountReads;

      await expect(w.screening().sweep()).resolves.toBe(1);

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(w.screened).toHaveLength(1);
      expect(w.accountReads).toBe(readsAtSignUp);
    });
  });

  describe("when an account under review takes a seat in a paying organization", () => {
    /** A held sign-up that then took a seat in a paying organization, five minutes on. */
    const paidAfterSignUp = async () => {
      const screening = await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");
      w.clock = START.add({ minutes: 5 });
      return {
        tenantId: "platform",
        screeningId: screening.screeningId,
        userId: "user_unsure",
        operatorId: "sign_up_screening",
        occurredAt: w.clock.epochMilliseconds,
      };
    };

    /** @scenario "A member who joins a paying organization after sign-up is not held" */
    it("lets the member through, and keeps them free once the seat goes, as its release was accepted", async () => {
      await paidAfterSignUp();

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);

      w.paidOrganizations.delete("org_paid");
      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
    });

    /** @scenario "A paid seat that frees a linked review's hold records its accepted fact" */
    it("records the review's screening accepted, once, when a gated door finds the paid seat", async () => {
      const fact = await paidAfterSignUp();

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);

      expect(w.accepted).toEqual([fact]);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toEqual(w.clock);
      await expect(w.review().reviews({ userIds: ["user_unsure"] })).resolves.toEqual([
        expect.objectContaining({ userId: "user_unsure", underReview: false }),
      ]);
    });

    /** @scenario "A paid seat that frees a linked review's hold records its accepted fact" */
    it("records it when the waiting accounts are read for a mail, and no second time", async () => {
      const fact = await paidAfterSignUp();

      await expect(w.hold().findHeld({ userIds: ["user_unsure"] })).resolves.toEqual([]);
      await expect(w.hold().findHeld({ userIds: ["user_unsure"] })).resolves.toEqual([]);

      expect(w.accepted).toEqual([fact]);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toEqual(w.clock);
    });

    /** @scenario "A paid seat that frees a linked review's hold records its accepted fact" */
    it("records one accepted fact for a door and a read arriving together", async () => {
      const fact = await paidAfterSignUp();
      const hold = w.hold();

      await expect(
        Promise.all([
          hold.isUnderReview({ userId: "user_unsure" }),
          hold.findHeld({ userIds: ["user_unsure"] }),
        ]),
      ).resolves.toEqual([false, []]);

      expect(w.accepted).toEqual([fact]);
    });

    /** @scenario "A paid seat that frees a linked review's hold records its accepted fact" */
    it("lets the paying account through, reports and tries again when the accept cannot be sent", async () => {
      const fact = await paidAfterSignUp();
      const failing = w.review();
      failing.connect({
        acceptSignUpScreening: {
          send: async () => {
            throw new Error("the event store is unreachable");
          },
        },
        recordSignUpScreeningSwitchedOff: { send: async () => {} },
      });

      await expect(
        w.hold({ releases: failing }).isUnderReview({ userId: "user_unsure" }),
      ).resolves.toBe(false);
      await expect(
        w.hold({ releases: failing }).findHeld({ userIds: ["user_unsure"] }),
      ).resolves.toEqual([]);
      expect(w.reported).toHaveLength(2);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toBeNull();

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      expect(w.accepted).toEqual([fact]);
    });

    /** @scenario "A paid seat that frees a linked review's hold records its accepted fact" */
    it("records nothing for a paid seat in watch, where the hold kept nothing back", async () => {
      await paidAfterSignUp();

      await expect(
        w.hold({ mode: "watch" }).isUnderReview({ userId: "user_unsure", runsCode: true }),
      ).resolves.toBe(false);

      expect(w.accepted).toEqual([]);
    });

    /** @scenario "A paid seat that frees an unlinked screening's hold records its accepted fact" */
    it("records the unlinked screening accepted when the first gated door finds the paid seat", async () => {
      await unlinkedAttempt();
      w.accounts.set("user_sam", { id: "user_sam", email: "sam.jones@acme.io", name: null });
      w.member({ userId: "user_sam", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");
      w.clock = START.add({ minutes: 31 });

      // The paid seat exempts the new screening, whose review holds nobody.
      await expect(w.hold().isUnderReview({ userId: "user_sam" })).resolves.toBe(false);

      expect(w.accepted).toEqual([
        {
          tenantId: "platform",
          screeningId: "scr_unlinked",
          userId: "user_sam",
          operatorId: "sign_up_screening",
          occurredAt: w.clock.epochMilliseconds,
        },
      ]);
      expect(w.modelAsked).toBe(0);
    });

    /** @scenario "A paid seat that frees an unlinked screening's hold inside the reuse window records its accepted fact" */
    it("records the unlinked screening accepted when the first gated door reuses it inside the window", async () => {
      await unlinkedAttempt();
      w.accounts.set("user_sam", { id: "user_sam", email: "sam.jones@acme.io", name: null });
      w.member({ userId: "user_sam", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");
      w.clock = START.add({ minutes: 5 });

      // The door answers again from the held attempt itself, which the paid seat now exempts.
      await expect(w.hold().isUnderReview({ userId: "user_sam" })).resolves.toBe(false);

      const fact = {
        tenantId: "platform",
        screeningId: "scr_unlinked",
        userId: "user_sam",
        operatorId: "sign_up_screening",
        occurredAt: w.clock.epochMilliseconds,
      };
      expect(w.accepted).toEqual([fact]);
      expect(w.screened).toEqual([]);
      w.clock = START.add({ minutes: 31 });
      await expect(w.hold().isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
      expect(w.accepted).toEqual([fact]);
    });

    /** @scenario "An unlinked screening that still holds its account inside the reuse window records no accepted fact" */
    it.each([
      { verdict: "unsure", decision: "unsure" as const },
      { verdict: "refused", decision: "refuse" as const },
    ])(
      "records nothing when the first gated door reuses an $verdict unlinked screening and no paid seat frees it",
      async ({ decision }) => {
        await unlinkedAttempt({ decision });
        w.accounts.set("user_sam", { id: "user_sam", email: "sam.jones@acme.io", name: null });
        w.clock = START.add({ minutes: 5 });

        await expect(w.hold().isUnderReview({ userId: "user_sam" })).resolves.toBe(true);

        expect(w.accepted).toEqual([]);
        expect(w.screened).toEqual([]);
        const attempt = await w.attempts.findState({ screeningId: "scr_unlinked" });
        expect(attempt?.review).toBeNull();
      },
    );

    /** @scenario "A member who joins a paying organization after sign-up is not held" */
    it("holds no key of a free organization for that member", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.founded({ userId: "user_unsure", organizationId: "org_free" });
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_free" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A member who joins a paying organization after sign-up is not held" */
    it("keeps the hold, and reports it, when the paid seat cannot be read", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      const service = w.hold();
      w.paidOrganizations = new (class extends Set<string> {
        override has(): boolean {
          throw new Error("plans are unreachable");
        }
      })();

      await expect(service.isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);
      expect(w.reported).toHaveLength(1);
    });
  });

  describe("when a switched-off account under review gets a paid seat", () => {
    /** A held founder staff switched off, then a colleague paid for the organization. */
    const paidWhileSwitchedOff = async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      await w.review().switchedOff({ userId: "user_unsure", occurredAt: START.epochMilliseconds });
      w.deactivated.add("user_unsure");
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");
      w.clock = START.add({ minutes: 5 });
    };

    /** @scenario "An account switched off and back on still waits on review until staff accept it" */
    it("still names the account held when the waiting accounts are read, and accepts nothing", async () => {
      await paidWhileSwitchedOff();

      await expect(w.hold().findHeld({ userIds: ["user_unsure"] })).resolves.toEqual([
        "user_unsure",
      ]);

      expect(w.accepted).toEqual([]);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toBeNull();
    });

    /** @scenario "An account switched off and back on still waits on review until staff accept it" */
    it("keeps the account under review at a gated door, and accepts nothing", async () => {
      await paidWhileSwitchedOff();

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);

      expect(w.accepted).toEqual([]);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toBeNull();
    });

    /** @scenario "An account switched off and back on still waits on review until staff accept it" */
    it("frees the account once it is switched back on, recording the accept once", async () => {
      await paidWhileSwitchedOff();
      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);

      w.deactivated.delete("user_unsure");

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(false);
      await expect(w.hold().findHeld({ userIds: ["user_unsure"] })).resolves.toEqual([]);
      expect(w.accepted).toHaveLength(1);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).not.toBeNull();
    });
  });

  describe("when the review store fails", () => {
    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("lets spending and sending through, holds a credential mint, and reports each", async () => {
      const service = w.hold({ store: w.failingReviews() });

      await expect(service.isUnderReview({ userId: "user_x" })).resolves.toBe(false);
      await expect(service.isUnderReview({ userId: "user_x", failClosed: true })).resolves.toBe(
        true,
      );
      expect(w.reported).toHaveLength(2);
    });

    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("holds nothing outside enforce, a credential mint included", async () => {
      const watching = w.hold({ mode: "watch", store: w.failingReviews() });

      await expect(watching.isUnderReview({ userId: "user_x", failClosed: true })).resolves.toBe(
        false,
      );
    });

    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("answers the same on Postgres when the database is unreachable", async () => {
      const unreachable = PrismaSignUpReviewRepository.create(unreachableDatabase());

      await expect(
        w.hold({ store: unreachable }).isUnderReview({ userId: "user_x" }),
      ).resolves.toBe(false);
      expect(w.reported).toHaveLength(1);
    });
  });

  describe("when the account is erased", () => {
    /** @scenario "Erasing an account deletes its review" */
    it("deletes its review with its attempts", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });

      await w.screening().eraseForUser({ userId: "user_unsure" });

      expect(w.reviews.rows.has("user_unsure")).toBe(false);
      expect(w.attempts.rows).toEqual([]);
    });
  });
});
