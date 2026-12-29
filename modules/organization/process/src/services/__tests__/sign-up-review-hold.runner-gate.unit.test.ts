/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The runner gate (ADR-223): a free account whose verdict is refuse or unsure is refused at the
 * doors that reach the workflow runner, in watch too; the hold's exemptions apply.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { holdWorld, START, type HoldWorld } from "./support/sign-up-review-hold-world.ts";

describe("SignUpReviewHoldService runner gate", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  const runner = ({ userId }: { userId: string }) =>
    w.hold({ mode: "watch" }).isUnderReview({ userId, runsCode: true });

  describe("when the account's attempt is gone before staff accept it", () => {
    /** @scenario "An account the runner gate refuses can always be accepted, even once its attempt is gone" */
    it("keeps it on the Ops list after the sweep, and Accept lets the runner doors through", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_watched", mode: "watch" });
      w.attempts.rows.splice(0);

      await expect(runner({ userId: "user_watched" })).resolves.toBe(true);
      await expect(w.review().reviews({ userIds: ["user_watched"] })).resolves.toEqual([
        expect.objectContaining({ decision: "unsure", underReview: true, review: null }),
      ]);
      await expect(w.accept({ userId: "user_watched" })).resolves.toEqual({ accepted: 1 });
      expect(w.accepted).toHaveLength(1);
      await expect(runner({ userId: "user_watched" })).resolves.toBe(false);
    });

    /** @scenario "An account the runner gate refuses can always be accepted, even once its attempt is gone" */
    it("accepts an account switched off while unsure, and lets the runner doors through", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_watched", mode: "watch" });
      await w.review().switchedOff({ userId: "user_watched", occurredAt: START.epochMilliseconds });

      await expect(w.review().reviews({ userIds: ["user_watched"] })).resolves.toEqual([
        expect.objectContaining({ underReview: true }),
      ]);
      await expect(w.accept({ userId: "user_watched" })).resolves.toEqual({ accepted: 1 });
      await expect(runner({ userId: "user_watched" })).resolves.toBe(false);
    });
  });

  describe("when SIGN_UP_SCREENING is watch and the screening would refuse the sign-up", () => {
    /** @scenario "In watch, an account the screening would refuse is refused at the doors that reach the workflow runner" */
    it("refuses the runner doors, and lets a door that only spends through", async () => {
      await w.signUp({ email: "xkqzvbt4471@gmail.com", userId: "user_refused", mode: "watch" });

      await expect(runner({ userId: "user_refused" })).resolves.toBe(true);
      await expect(
        w.hold({ mode: "watch" }).isUnderReview({ userId: "user_refused" }),
      ).resolves.toBe(false);
    });

    /** @scenario "In watch, an account the screening would refuse is refused at the doors that reach the workflow runner" */
    it("lets the runner doors through with SIGN_UP_RUNNER_GATE off", async () => {
      await w.signUp({ email: "xkqzvbt4471@gmail.com", userId: "user_refused", mode: "watch" });

      await expect(
        w
          .hold({ mode: "watch", runnerGate: false })
          .isUnderReview({ userId: "user_refused", runsCode: true }),
      ).resolves.toBe(false);
    });

    /** @scenario "In watch, an account the screening would refuse is refused at the doors that reach the workflow runner" */
    it("refuses an allowed founder whose company the screening flagged", async () => {
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_sam", mode: "watch" });
      w.clock = START.subtract({ hours: 2 });
      for (const [userId, companyName] of [
        ["user_one", "acme1001"],
        ["user_two", "Acme-1002"],
      ] as const) {
        w.accounts.set(userId, { id: userId, email: `${userId}@acme.io`, name: null });
        await w.screening({ mode: "watch" }).screenCompany({ userId, companyName });
      }
      w.clock = START;

      await w.screening({ mode: "watch" }).screenCompany({
        userId: "user_sam",
        companyName: "ACME 1003",
      });

      await expect(runner({ userId: "user_sam" })).resolves.toBe(true);
    });

    /** @scenario "In watch, an account the screening would refuse is refused at the doors that reach the workflow runner" */
    it("refuses a key no person owns in the account's free organization, and none in a paying one", async () => {
      await w.signUp({ email: "xkqzvbt4471@gmail.com", userId: "user_refused", mode: "watch" });
      w.founded({ userId: "user_refused", organizationId: "org_acme" });
      const hold = w.hold({ mode: "watch" });

      await expect(
        hold.isOrganizationUnderReview({ organizationId: "org_acme", runsCode: true }),
      ).resolves.toBe(true);
      await expect(hold.isOrganizationUnderReview({ organizationId: "org_acme" })).resolves.toBe(
        false,
      );
      w.paidOrganizations.add("org_acme");
      await expect(
        hold.isOrganizationUnderReview({ organizationId: "org_acme", runsCode: true }),
      ).resolves.toBe(false);
    });
  });

  describe("when the screening allowed the sign-up", () => {
    /** @scenario "In watch, an account the screening allowed reaches the workflow runner" */
    it("lets the runner doors through", async () => {
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_allowed", mode: "watch" });

      await expect(runner({ userId: "user_allowed" })).resolves.toBe(false);
    });
  });

  describe("when the account is exempt from the hold", () => {
    /** @scenario "A paying organization's member, or an account staff accepted, reaches the workflow runner whatever its verdict" */
    it("lets a paying organization's member through", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure", mode: "watch" });
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");

      await expect(runner({ userId: "user_unsure" })).resolves.toBe(false);
    });

    /** @scenario "A paying organization's member, or an account staff accepted, reaches the workflow runner whatever its verdict" */
    it("lets an account staff accepted through", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure", mode: "watch" });
      await expect(runner({ userId: "user_unsure" })).resolves.toBe(true);

      await w.accept({ userId: "user_unsure" });

      await expect(runner({ userId: "user_unsure" })).resolves.toBe(false);
    });
  });

  describe("when the account was made before screening existed", () => {
    /** @scenario "An account with no screening is screened at a runner door before it is decided" */
    it("screens it once on the existing door before answering, in watch too", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });
      const hold = w.hold({ mode: "watch" });

      const answers = await Promise.all([
        hold.isUnderReview({ userId: "user_old", runsCode: true }),
        hold.isUnderReview({ userId: "user_old", runsCode: true }),
      ]);

      expect(answers).toEqual([true, true]);
      expect(w.screened).toEqual([
        expect.objectContaining({ door: "existing", decision: "unsure" }),
      ]);
    });
  });

  describe("when the decision model gave no answer", () => {
    /** @scenario "Where the decision model gave no answer, the other layers decide at the runner doors" */
    it("lets the score's allow stand at the runner doors, and its unsure refuse there", async () => {
      await w.signUp({
        email: "sam.jones@acme.io",
        userId: "user_allowed",
        mode: "watch",
        modelMode: "enforce",
      });
      await w.signUp({
        email: "xkqzvbtw@gmail.com",
        userId: "user_unsure",
        mode: "watch",
        modelMode: "enforce",
      });

      expect(w.screened.map(({ decision, decidedBy }) => ({ decision, decidedBy }))).toEqual([
        { decision: "allow", decidedBy: "score" },
        { decision: "unsure", decidedBy: "score" },
      ]);
      await expect(runner({ userId: "user_allowed" })).resolves.toBe(false);
      await expect(runner({ userId: "user_unsure" })).resolves.toBe(true);
    });

    /** @scenario "Where the decision model gave no answer, the other layers decide at the runner doors" */
    it("still reads an unsure recorded for a missing answer before the fallback by its score", async () => {
      for (const [userId, email] of [
        ["user_allowed", "sam.jones@acme.io"],
        ["user_unsure", "xkqzvbtw@gmail.com"],
      ] as const) {
        const screened = await w.signUp({ email, userId, mode: "watch", modelMode: "enforce" });
        const index = w.attempts.rows.findIndex((row) => row.screeningId === screened.screeningId);
        const row = w.attempts.rows[index]!;
        w.attempts.rows[index] = {
          ...row,
          decision: "unsure",
          decidedBy: "model",
          underReview: true,
          runnerDecision: row.decision,
        };
      }

      await expect(runner({ userId: "user_allowed" })).resolves.toBe(false);
      await expect(runner({ userId: "user_unsure" })).resolves.toBe(true);
    });
  });
});
