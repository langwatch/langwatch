/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Staff's review list (ADR-223): an account a paid seat freed leaves it at once, accepted.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { holdWorld, START, type HoldWorld } from "./support/sign-up-review-hold-world.ts";

const HELD = "xkqzvbtw@gmail.com";

describe("SignUpReviewHoldService.reviews()", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  /** A held sign-up, linked to its account, that took a seat in a paying organization. */
  const paidAfterSignUp = async () => {
    const screening = await w.signUp({ email: HELD, userId: "user_unsure" });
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

  describe("given enforce", () => {
    /** @scenario "A held account that takes a paid seat leaves staff's review list" */
    it("lists a linked account a paid seat freed as accepted, recording the accept once", async () => {
      const fact = await paidAfterSignUp();

      await expect(w.hold().reviews({ userIds: ["user_unsure"] })).resolves.toEqual([
        expect.objectContaining({ userId: "user_unsure", underReview: false, review: "accepted" }),
      ]);
      await w.hold().reviews({ userIds: ["user_unsure"] });

      expect(w.accepted).toEqual([fact]);
      expect(w.reviews.rows.get("user_unsure")?.settledAt).toEqual(w.clock);
    });

    /** @scenario "A held account that takes a paid seat leaves staff's review list" */
    it("lists an account held only by its address, freed by a paid seat, as not under review", async () => {
      await w.screening().screen({ email: HELD, door: "email" });
      w.accounts.set("user_new", { id: "user_new", email: HELD, name: null });
      w.member({ userId: "user_new", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");

      const listed = await w.hold().reviews({ userIds: ["user_new"] });

      expect(listed.filter((entry) => entry.underReview)).toEqual([]);
      expect(w.accepted).toEqual([
        expect.objectContaining({ userId: "user_new", operatorId: "sign_up_screening" }),
      ]);
    });

    /** @scenario "A held account that takes a paid seat leaves staff's review list" */
    it("keeps a held account with no paid seat under review, recording nothing", async () => {
      await w.signUp({ email: HELD, userId: "user_unsure" });

      await expect(w.hold().reviews({ userIds: ["user_unsure"] })).resolves.toEqual([
        expect.objectContaining({ userId: "user_unsure", underReview: true, review: null }),
      ]);
      expect(w.accepted).toEqual([]);
    });

    /** @scenario "A held account that takes a paid seat leaves staff's review list" */
    it("keeps an account staff switched off under review, paid seat or not", async () => {
      await paidAfterSignUp();
      w.deactivated.add("user_unsure");

      await expect(w.hold().reviews({ userIds: ["user_unsure"] })).resolves.toEqual([
        expect.objectContaining({ userId: "user_unsure", underReview: true }),
      ]);
      expect(w.accepted).toEqual([]);
    });

    /** @scenario "A paid seat that cannot be read keeps the account on staff's review list" */
    it("still answers, keeping the account under review and reporting once, when the paid seat cannot be read", async () => {
      await w.signUp({ email: HELD, userId: "user_unsure" });
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      w.paidOrganizations = new (class extends Set<string> {
        override has(): boolean {
          throw new Error("plans are unreachable");
        }
      })();

      await expect(w.hold().reviews({ userIds: ["user_unsure"] })).resolves.toEqual([
        expect.objectContaining({ userId: "user_unsure", underReview: true }),
      ]);
      expect(w.reported).toHaveLength(1);
      expect(w.accepted).toEqual([]);
    });
  });

  describe("given watch", () => {
    /** @scenario "A held account that takes a paid seat leaves staff's review list" */
    it("lists the review as it stands and records nothing, as the hold kept nothing back", async () => {
      await paidAfterSignUp();

      await w.hold({ mode: "watch" }).reviews({ userIds: ["user_unsure"] });

      expect(w.accepted).toEqual([]);
    });
  });
});
