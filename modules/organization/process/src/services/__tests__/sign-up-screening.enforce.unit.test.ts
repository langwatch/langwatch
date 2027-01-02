/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Enforce refuses what the score or the decision model refuses (ADR-223 decision 4); watch and
 * off refuse nobody, and a refused company switches its founder's account off.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { PrismaSignUpReviewRepository } from "../../repositories/prisma/prisma.sign-up-review.repository.ts";
import { screeningWorld, type ScreeningWorld } from "./support/sign-up-screening-world.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

describe("SignUpScreeningService in enforce mode", () => {
  let w: ScreeningWorld;
  beforeEach(() => {
    w = screeningWorld();
  });

  const screenIn = async ({
    email,
    mode = "enforce",
  }: {
    email: string;
    mode?: "off" | "watch" | "enforce";
  }) => w.screening({ mode, modelMode: "enforce" }).screen({ email, door: "email" });

  describe("when the decision model refuses the address", () => {
    beforeEach(() => w.answers(0.9));

    /** @scenario "In enforce mode a refused sign-up sees that sign-ups are closed" */
    it("answers that the sign-up is not allowed", async () => {
      const result = await screenIn({ email: "xkqzvbtw@gmail.com" });

      expect(result).toMatchObject({
        outcome: "screened",
        screening: { decision: "refuse", decidedBy: "model", allowed: false },
      });
    });

    /** @scenario "In enforce mode an invited address the screening would refuse is let in under review" */
    it("lets an invited address in under review", async () => {
      w.invites.invites.push({
        email: "xkqzvbtw@gmail.com",
        inviteCode: "code",
        status: "PENDING",
      });

      const result = await screenIn({ email: "xkqzvbtw@gmail.com" });

      expect(result).toMatchObject({
        outcome: "screened",
        screening: { decision: "unsure", underReview: true, allowed: true },
      });
    });

    /** @scenario "In enforce mode an invited address the screening would refuse is let in under review" */
    it("lets an address invited after its refusal in under review, even within 30 minutes", async () => {
      await screenIn({ email: "xkqzvbtw@gmail.com" });
      w.invites.invites.push({
        email: "xkqzvbtw@gmail.com",
        inviteCode: "code",
        status: "PENDING",
      });
      w.clock = w.clock.add({ minutes: 10 });

      w.accounts.set("user_new", { email: "xkqzvbtw@gmail.com", name: null });
      const service = w.screening({ mode: "enforce", modelMode: "enforce" });
      const again = await service.screen({ email: "xkqzvbtw@gmail.com", door: "email" });
      if (again.outcome !== "screened") throw new Error("expected a screening");
      await service.link({ screeningId: again.screening.screeningId, userId: "user_new" });

      expect(again).toMatchObject({
        outcome: "screened",
        screening: { decision: "unsure", underReview: true, allowed: true },
      });
      await expect(w.reviews.find({ userId: "user_new" })).resolves.toMatchObject({
        decision: "unsure",
        underReview: true,
      });
      expect(w.sent.at(-1)).toMatchObject({ decision: "unsure" });
    });

    /** @scenario "Only enforce refuses, so switching back to watch lets a refused sign-up in again" */
    it("lets the same sign-up in with SIGN_UP_SCREENING watch, and screens nothing when off", async () => {
      const watched = await screenIn({ email: "xkqzvbtw@gmail.com", mode: "watch" });
      const off = await screenIn({ email: "other.person@gmail.com", mode: "off" });

      expect(watched).toMatchObject({
        outcome: "screened",
        screening: { decision: "refuse", allowed: true },
      });
      expect(off).toEqual({ outcome: "off" });
    });
  });

  describe("when the decision model gives no answer", () => {
    beforeEach(() => {
      w.channel.reply = async () => {
        throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      };
    });

    /** @scenario "In enforce mode a score past the refuse band refuses the sign-up when the decision model gives no answer" */
    it("refuses an address past the score's refuse band and never one the score allows", async () => {
      const banded = await screenIn({ email: "xkqzvbt4471@gmail.com" });
      const ordinary = await screenIn({ email: "sam.jones@acme.io" });

      expect(banded).toMatchObject({
        outcome: "screened",
        screening: { decision: "refuse", decidedBy: "score", allowed: false },
      });
      expect(ordinary).toMatchObject({
        outcome: "screened",
        screening: { decision: "unsure", decidedBy: "score", allowed: true, underReview: true },
      });
    });
  });

  describe("when a founder creates a company the decision model refuses", () => {
    beforeEach(() => w.answers(0.9));

    /** @scenario "In enforce mode a company the screening refuses switches its founder's account off" */
    it("holds the founder at once and asks for the switch-off in the screened fact, ids only", async () => {
      await w.allowedAt();
      const service = w.screening({ mode: "enforce", modelMode: "enforce" });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(w.companyAttempt()).toMatchObject({ decision: "refuse", decidedBy: "model" });
      await expect(w.heldBy(service).isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
      expect(w.refusals()).toEqual([
        { screeningId: w.companyAttempt()?.screeningId, userId: "user_sam" },
      ]);
    });

    /** @scenario "In enforce mode a company the screening refuses switches its founder's account off" */
    it("leaves nothing behind when the fact cannot be sent, so the next check asks again", async () => {
      await w.allowedAt();
      const failing = w.screening({ mode: "enforce", modelMode: "enforce" });
      failing.connect({
        send: async () => {
          throw new Error("queue unavailable");
        },
      });

      await failing.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });
      expect(w.companyAttempt()).toBeUndefined();

      await w
        .screening({ mode: "enforce", modelMode: "enforce" })
        .screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });
      expect(w.refusals()).toEqual([
        { screeningId: w.companyAttempt()?.screeningId, userId: "user_sam" },
      ]);
    });

    /** @scenario "A company refusal never switches off a paying organization's member, an accepted account, or anybody in watch" */
    it("records no refused fact for an accepted founder, a paying member, or in watch", async () => {
      await w.acceptedAt();
      await w.screening({ mode: "enforce", modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "Northwind Traders",
      });

      w.accounts.set("user_kim", { email: "kim.lee@acme.io", name: "Kim Lee" });
      await w
        .screening({ mode: "enforce", modelMode: "enforce", paying: true })
        .screenCompany({ userId: "user_kim", companyName: "Contoso Partners" });

      w.accounts.set("user_ann", { email: "ann.diaz@acme.io", name: "Ann Diaz" });
      await w.screening({ mode: "watch", modelMode: "enforce" }).screenCompany({
        userId: "user_ann",
        companyName: "Fabrikam Holdings",
      });

      expect(w.refusals()).toEqual([]);
    });

    /** @scenario "A company refusal never switches off a paying organization's member, an accepted account, or anybody in watch" */
    it("records no refused fact when the founder took a paid seat while the model was asked", async () => {
      await w.allowedAt();
      const answer = w.channel.reply;
      w.channel.reply = async (request) => {
        w.paidSince = true;
        return answer(request);
      };

      await w.screening({ mode: "enforce", modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "Northwind Traders",
      });

      expect(w.companyAttempt()).toMatchObject({ decision: "refuse", underReview: false });
      expect(w.refusals()).toEqual([]);
    });

    /** @scenario "A company refusal never switches off a paying organization's member, an accepted account, or anybody in watch" */
    it("checks nothing when whether staff accepted the founder cannot be read", async () => {
      await w.acceptedAt();
      const reviewStore = PrismaSignUpReviewRepository.create(unreachableDatabase());

      await w.screening({ mode: "enforce", modelMode: "enforce", reviewStore }).screenCompany({
        userId: "user_sam",
        companyName: "Northwind Traders",
      });

      expect(w.modelAsked()).toBe(0);
      expect(w.companyAttempt()).toBeUndefined();
      expect(w.refusals()).toEqual([]);
      expect(w.reported).toHaveLength(1);
    }, 15_000);
  });
});
