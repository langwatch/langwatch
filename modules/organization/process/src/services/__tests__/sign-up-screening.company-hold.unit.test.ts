/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * A company created or renamed: a series holds its founder in enforce only; an accept wins.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  never,
  START,
  screeningWorld,
  type ScreeningWorld,
} from "./support/sign-up-screening-world.ts";

describe("SignUpScreeningService for a company created or renamed", () => {
  let w: ScreeningWorld;
  beforeEach(() => {
    w = screeningWorld();
  });

  describe("when recent company names differ from the new one only by their number", () => {
    beforeEach(async () => {
      await w.screenedCompany({ companyName: "acme1001", hoursAgo: 30 });
      await w.screenedCompany({ companyName: "Acme-1002", hoursAgo: 2 });
    });

    /** @scenario "A company name that differs from recent company names only by its number is a series" */
    it("records unsure decided by series on the company door, without asking the model", async () => {
      w.answers(0.01);
      const asked = w.modelAsked();

      await w.screening({ modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "ACME 1003",
      });

      expect(w.modelAsked()).toBe(asked);
      expect(w.companyAttempt()).toMatchObject({
        door: "company",
        decision: "unsure",
        decidedBy: "series",
        signalIds: ["company_name_series"],
        underReview: true,
        userId: "user_sam",
        companyName: "ACME 1003",
        companySeriesKey: "acme#",
      });
      expect(w.companyFact()).toMatchObject({ door: "company", decidedBy: "series" });
    });

    /** @scenario "The series check reads only look-alikes, so a crowded window hides no series" */
    it("still finds them behind a thousand newer unrelated companies", async () => {
      for (let index = 0; index < 1_000; index++) {
        await w.attempts.create({
          row: {
            screeningId: `crowd_${index}`,
            email: `crowd.${index}@founders.io`,
            name: null,
            door: "company",
            decision: "allow",
            decidedBy: "score",
            signalIds: [],
            underReview: false,
            userId: `user_crowd_${index}`,
            companyName: `Northwind ${index} Traders`,
            companySeriesKey: "northwind#traders",
            createdAt: START.subtract({ minutes: 30 }),
          },
        });
      }

      await w.screening().screenCompany({ userId: "user_sam", companyName: "acme1003" });

      expect(w.companyAttempt()?.decidedBy).toBe("series");
    });

    /** @scenario "In enforce, a flagged company holds its founder's account and its card says held" */
    it("puts an allowed founder's account under review in enforce", async () => {
      await w.allowedAt();
      const service = w.screening({ mode: "enforce" });
      const hold = w.heldBy(service);
      await expect(hold.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);

      await service.screenCompany({ userId: "user_sam", companyName: "acme1003" });

      await expect(hold.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
    });

    /** @scenario "A hold placed after an account was let through is seen at its next gated call" */
    it("is seen by a process that let the account through before, and by any other", async () => {
      await w.allowedAt();
      const before = w.heldBy(w.screening({ mode: "enforce" }));
      const other = w.heldBy(w.screening({ mode: "enforce" }));
      await before.isUnderReview({ userId: "user_sam" });
      await other.isUnderReview({ userId: "user_sam" });

      await w.screening({ mode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "acme1003",
      });

      await expect(before.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
      await expect(other.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
    });

    /** @scenario "A hold placed after an account was let through is seen at its next gated call" */
    it("remembers only an account staff accepted, which no later screening holds again", async () => {
      await w.acceptedAt();
      const service = w.heldBy(w.screening({ mode: "enforce" }));
      await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
      w.reviews.rows.set("user_sam", {
        ...(w.reviews.rows.get("user_sam") ?? never()),
        underReview: true,
      });

      await expect(service.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
    });

    /** @scenario "In watch, a flagged company is recorded and shown but holds nobody" */
    it("records the flagged company in watch and holds nobody", async () => {
      await w.allowedAt();
      const service = w.screening({ mode: "watch" });

      await service.screenCompany({ userId: "user_sam", companyName: "acme1003" });

      expect(w.companyAttempt()).toMatchObject({
        door: "company",
        decidedBy: "series",
        underReview: true,
      });
      await expect(w.heldBy(service, "watch").isUnderReview({ userId: "user_sam" })).resolves.toBe(
        false,
      );
      expect(w.reviews.rows.get("user_sam")?.underReview).toBe(false);
    });

    /** @scenario "A verdict recorded in watch does not hold the account once enforce is turned on" */
    it("leaves no hold behind from a company flagged in watch, once enforce is on", async () => {
      await w.allowedAt();
      await w.screening({ mode: "watch" }).screenCompany({
        userId: "user_sam",
        companyName: "acme1003",
      });

      await expect(
        w.heldBy(w.screening({ mode: "enforce" })).isUnderReview({ userId: "user_sam" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A verdict recorded in watch does not hold the account once enforce is turned on" */
    it("holds nobody when enforce reuses the company verdict watch recorded minutes before", async () => {
      await w.allowedAt();
      await w.screening({ mode: "watch" }).screenCompany({
        userId: "user_sam",
        companyName: "acme1003",
      });

      await w.screening({ mode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "ACME-1003",
      });

      expect(w.reviews.rows.get("user_sam")?.underReview).toBe(false);
      await expect(
        w.heldBy(w.screening({ mode: "enforce" })).isUnderReview({ userId: "user_sam" }),
      ).resolves.toBe(false);
    });

    /** @scenario "An account staff accepted is not put back under review by a later company" */
    it("leaves an accepted account's review closed, and records the company as not waiting", async () => {
      await w.acceptedAt();

      await w.screening({ mode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "acme1003",
      });

      expect(w.reviews.rows.get("user_sam")).toMatchObject({ underReview: false });
      expect(w.companyAttempt()).toMatchObject({ decidedBy: "series", underReview: false });
      expect(w.companyFact()).toMatchObject({ decidedBy: "series", underReview: false });
      await expect(
        w.heldBy(w.screening({ mode: "enforce" })).isUnderReview({ userId: "user_sam" }),
      ).resolves.toBe(false);
    });
  });

  describe("when a staff accept lands while the company check waits on the decision model", () => {
    /** @scenario "A founder accepted while the company check waits on the decision model is not shown as held" */
    it("reads the accept again before writing, so the attempt, the fact and the hold agree", async () => {
      await w.allowedAt("unsure");
      await w.reviews.holdForReview({
        userId: "user_sam",
        screeningId: "earlier_sign_up",
        decision: "unsure",
      });
      w.answers(0.6);
      const answer = w.channel.reply;
      w.channel.reply = async (request) => {
        await w.reviews.settle({ userId: "user_sam", at: START });
        return answer(request);
      };

      await w.screening({ mode: "enforce", modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "Northwind Traders",
      });

      expect(w.modelAsked()).toBe(1);
      expect(w.companyAttempt()).toMatchObject({ decision: "unsure", underReview: false });
      expect(w.companyFact()).toMatchObject({ decision: "unsure", underReview: false });
      expect(w.reviews.rows.get("user_sam")).toMatchObject({ underReview: false });
    });
  });

  describe("when the founder renames the company back and forth", () => {
    const companyAttempts = () => w.attempts.rows.filter((row) => row.door === "company");

    /** @scenario "A company renamed to a name its founder had screened within 30 minutes reuses that screening" */
    it("reuses the founder's screening of the same folded name, with no model call or fact", async () => {
      w.answers(0.1);
      const service = w.screening({ modelMode: "watch" });
      await service.screenCompany({ userId: "user_sam", companyName: "Northwind 7 Systems" });
      w.clock = START.add({ minutes: 5 });
      await service.screenCompany({ userId: "user_sam", companyName: "Contoso Labs" });
      w.clock = START.add({ minutes: 10 });

      await service.screenCompany({ userId: "user_sam", companyName: "northwind-7-systems" });
      await service.screenCompany({ userId: "user_sam", companyName: "CONTOSO  LABS" });

      expect(w.modelAsked()).toBe(2);
      expect(companyAttempts()).toHaveLength(2);
      expect(w.sent).toHaveLength(2);
    });

    /** @scenario "A company renamed to a name its founder had screened within 30 minutes reuses that screening" */
    it("screens the name anew after 30 minutes, and for another founder at once", async () => {
      w.accounts.set("user_kim", { email: "kim@acme.io", name: null });
      const service = w.screening();
      await service.screenCompany({ userId: "user_sam", companyName: "Contoso Labs" });
      await service.screenCompany({ userId: "user_kim", companyName: "Contoso Labs" });
      w.clock = START.add({ minutes: 31 });

      await service.screenCompany({ userId: "user_sam", companyName: "Contoso Labs" });

      expect(companyAttempts()).toHaveLength(3);
      expect(w.sent).toHaveLength(3);
    });
  });

  describe("when a sign-up the door never linked holds the founder by address", () => {
    /** @scenario "A company check that frees an unlinked screening's hold records its accepted fact" */
    it("records the unlinked screening accepted, in the screening's name, before the founder is freed", async () => {
      await w.attempts.create({
        row: {
          screeningId: "scr_unlinked",
          email: "sam.jones@acme.io",
          name: null,
          door: "email",
          decision: "unsure",
          decidedBy: "score",
          signalIds: ["random_address"],
          underReview: true,
          userId: null,
          createdAt: START.subtract({ hours: 1 }),
        },
      });
      const service = w.screening({ mode: "enforce", modelMode: "enforce" });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(w.companyAttempt()).toMatchObject({ decision: "allow", underReview: false });
      expect(w.accepted).toEqual([
        {
          tenantId: "platform",
          screeningId: "scr_unlinked",
          userId: "user_sam",
          operatorId: "sign_up_screening",
          occurredAt: START.epochMilliseconds,
        },
      ]);
      await expect(w.attempts.findState({ screeningId: "scr_unlinked" })).resolves.toMatchObject({
        review: "accepted",
      });
      expect(w.reviews.rows.get("user_sam")).toMatchObject({ underReview: false, settledAt: null });
      await expect(w.heldBy(service).findHeld({ userIds: ["user_sam"] })).resolves.toEqual([]);
    });
  });

  describe("when the decision model gives no answer about a company with no series", () => {
    /** @scenario "With no answer from the decision model, a company name is decided by the score's bands" */
    it("records the score's allow on the company door and does not hold the founder in enforce", async () => {
      await w.allowedAt();
      const service = w.screening({ mode: "enforce", modelMode: "enforce" });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(w.companyAttempt()).toMatchObject({
        door: "company",
        decision: "allow",
        decidedBy: "score",
        underReview: false,
      });
      expect(w.companyFact()).toMatchObject({ modelReason: "model_unavailable" });
      await expect(w.heldBy(service).isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
    });
  });
});
