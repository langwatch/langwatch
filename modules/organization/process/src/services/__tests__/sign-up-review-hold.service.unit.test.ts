import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The review hold's answer (ADR-223 decision 3): who waits on review after a screened sign-up,
 * and who is screened at their first gated door.
 */
import type { SignUpDecisionModel } from "../sign-up-screening-layers.service.ts";
import { holdWorld, type HoldWorld } from "./support/sign-up-review-hold-world.ts";

describe("SignUpReviewHoldService", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  describe("when the account signed up through a screened door", () => {
    /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
    it("answers that an unsure account waits on review", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });

      await expect(w.hold().isUnderReview({ userId: "user_unsure" })).resolves.toBe(true);
      expect(w.reviews.rows.get("user_unsure")).toMatchObject({
        screeningId: "screening_1",
        underReview: true,
        settledAt: null,
      });
    });

    /** @scenario "An account the screening allowed is never held" */
    it("never holds an allowed account, and reads its review again rather than screening it", async () => {
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      const service = w.hold();
      const readsAtSignUp = w.accountReads;

      await expect(service.isUnderReview({ userId: "user_allowed" })).resolves.toBe(false);
      await expect(service.isUnderReview({ userId: "user_allowed" })).resolves.toBe(false);

      expect(w.reviews.rows.get("user_allowed")).toMatchObject({ underReview: false });
      expect(w.screened).toHaveLength(1);
      expect(w.accountReads).toBe(readsAtSignUp);
    });

    /** @scenario "A sign-up the screening would refuse that still got in waits on review" */
    it("holds an account whose refused sign-up still got in, as an organization's own connection lets it", async () => {
      const verdict = await w.signUp({ email: "xkqzvbt4471@gmail.com", userId: "user_refused" });

      expect(verdict).toMatchObject({ decision: "refuse", allowed: false });
      await expect(w.hold().isUnderReview({ userId: "user_refused" })).resolves.toBe(true);
    });
  });

  describe("when SIGN_UP_SCREENING is not enforce", () => {
    /** @scenario "Watch mode holds nobody but still screens an account at its first gated door" */
    it("holds nobody in watch mode, and records the unscreened account's verdict", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });

      await expect(w.hold({ mode: "watch" }).isUnderReview({ userId: "user_old" })).resolves.toBe(
        false,
      );
      await vi.waitFor(() => expect(w.reviews.rows.has("user_old")).toBe(true));
      expect(w.screened).toEqual([
        expect.objectContaining({ door: "existing", decision: "unsure", underReview: true }),
      ]);
      expect(w.attempts.rows[0]).toMatchObject({ door: "existing", userId: "user_old" });
      expect(w.reviews.rows.get("user_old")?.underReview).toBe(false);
    });

    /** @scenario "Watch mode holds nobody but still screens an account at its first gated door" */
    it("answers before the decision model does, and screens once for requests arriving together", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });
      let answer: (value: Awaited<ReturnType<SignUpDecisionModel["decide"]>>) => void = () => {};
      w.decide = () => {
        return new Promise((resolve) => {
          answer = resolve;
        });
      };
      const service = w.hold({ mode: "watch", modelMode: "watch" });

      await expect(service.isUnderReview({ userId: "user_old" })).resolves.toBe(false);
      await expect(service.isUnderReview({ userId: "user_old" })).resolves.toBe(false);
      await vi.waitFor(() => expect(w.modelAsked).toBe(1));
      expect(w.screened).toEqual([]);

      answer({ outcome: "no_answer", reason: "model_timed_out", prompt: null });
      await vi.waitFor(() => expect(w.screened).toHaveLength(1));
      expect(w.screened[0]).toMatchObject({ door: "existing", modelReason: "model_timed_out" });
    });

    /** @scenario "A verdict recorded in watch does not hold the account once enforce is turned on" */
    it("records the would-be hold on the attempt and the fact, and holds nothing in enforce", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_watched", mode: "watch" });

      expect(w.screened).toEqual([
        expect.objectContaining({ decision: "unsure", underReview: true }),
      ]);
      expect(w.attempts.rows[0]?.underReview).toBe(true);
      expect(w.reviews.rows.get("user_watched")).toMatchObject({
        decision: "unsure",
        underReview: false,
      });
      await expect(w.hold().isUnderReview({ userId: "user_watched" })).resolves.toBe(false);
      expect(w.screened).toHaveLength(1);
    });

    /** @scenario "With screening off nobody is held and nothing is screened" */
    it("holds nobody and screens nothing when off", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });

      await expect(w.hold({ mode: "off" }).isUnderReview({ userId: "user_old" })).resolves.toBe(
        false,
      );
      expect(w.accountReads).toBe(0);
      expect(w.screened).toEqual([]);
      expect(w.reviews.rows.size).toBe(0);
    });
  });

  describe("when the account was made before screening existed", () => {
    /** @scenario "An account made before screening is screened at its first gated door" */
    it("screens it once on the existing door with its address and name, and holds it", async () => {
      w.accounts.set("user_old", {
        id: "user_old",
        email: "XKQZVBTW@gmail.com",
        name: "Old Timer",
      });
      const service = w.hold();

      await expect(service.isUnderReview({ userId: "user_old" })).resolves.toBe(true);
      await expect(service.isUnderReview({ userId: "user_old" })).resolves.toBe(true);

      expect(w.screened).toHaveLength(1);
      expect(w.screened[0]).toMatchObject({
        door: "existing",
        decision: "unsure",
        underReview: true,
      });
      expect(w.attempts.rows).toEqual([
        expect.objectContaining({
          email: "xkqzvbtw@gmail.com",
          name: "Old Timer",
          door: "existing",
          userId: "user_old",
        }),
      ]);
      // The screening's read and the erasure check after its writes; the second call reads none.
      expect(w.accountReads).toBe(2);
    });

    /** @scenario "An account made before screening is screened at its first gated door" */
    it("screens it once when several gated requests arrive together", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });
      const service = w.hold();

      const answers = await Promise.all(
        [1, 2, 3].map(() => service.isUnderReview({ userId: "user_old" })),
      );

      expect(answers).toEqual([true, true, true]);
      expect(w.screened).toHaveLength(1);
      expect(w.attempts.rows).toHaveLength(1);
    });

    /** @scenario "An existing account the rules would refuse is held, not refused" */
    it("holds an existing account on a throwaway domain", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "sam@mailinator.com", name: null });

      await expect(w.hold().isUnderReview({ userId: "user_old" })).resolves.toBe(true);
      expect(w.screened[0]).toMatchObject({
        door: "existing",
        decision: "refuse",
        decidedBy: "hard_rule",
        underReview: true,
      });
    });

    /** @scenario "An existing account in a paying organization is screened for the record but never held" */
    it("records the verdict but never holds a member of a paying organization", async () => {
      w.accounts.set("user_paying", { id: "user_paying", email: "xkqzvbtw@gmail.com", name: null });
      w.member({ userId: "user_paying", organizationId: "org_free" });
      w.member({ userId: "user_paying", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");

      await expect(
        w.hold({ modelMode: "enforce" }).isUnderReview({ userId: "user_paying" }),
      ).resolves.toBe(false);
      expect(w.modelAsked).toBe(0);
      expect(w.screened[0]).toMatchObject({
        door: "existing",
        decision: "unsure",
        decidedBy: "score",
        underReview: false,
      });
      expect(w.screened[0]).not.toHaveProperty("modelReason");
      expect(w.attempts.rows[0]?.underReview).toBe(false);
      expect(w.reviews.rows.get("user_paying")?.underReview).toBe(false);
    });

    it("holds nobody and records nothing for an account with no address", async () => {
      w.accounts.set("user_none", { id: "user_none", email: null, name: null });

      await expect(w.hold().isUnderReview({ userId: "user_none" })).resolves.toBe(false);
      expect(w.screened).toEqual([]);
      expect(w.reviews.rows.size).toBe(0);
    });
  });
});
