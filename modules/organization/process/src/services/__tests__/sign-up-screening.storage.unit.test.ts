/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * SignUpScreeningService's attempt store: linking, the 90-day sweep, erasure, a store that fails.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { PrismaSignUpAttemptRepository } from "../../repositories/prisma/prisma.sign-up-attempt.repository.ts";
import { PrismaSignUpReviewRepository } from "../../repositories/prisma/prisma.sign-up-review.repository.ts";
import type { SignUpScreeningService } from "../sign-up-screening.service.ts";
import { START, screeningWorld, type ScreeningWorld } from "./support/sign-up-screening-world.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

describe("SignUpScreeningService attempt store", () => {
  let w: ScreeningWorld;
  beforeEach(() => {
    w = screeningWorld();
  });

  describe("when the attempt is stored", () => {
    /** @scenario "The attempt store keeps the address and name under the screening id" */
    it("keeps the address and name under the screening id the fact carries", async () => {
      const verdict = await w.screen({ email: " Sam.Jones@acme.io ", name: "Sam Jones" });

      expect(w.attempts.rows).toEqual([
        expect.objectContaining({
          screeningId: verdict?.screeningId,
          email: "sam.jones@acme.io",
          name: "Sam Jones",
          door: "email",
          userId: null,
        }),
      ]);
      expect(w.sent[0]?.screeningId).toBe(verdict?.screeningId);
    });

    it("links the account a door wrote to its screening", async () => {
      const verdict = await w.screen({ email: "sam.jones@acme.io" });

      await w.screening().link({ screeningId: verdict?.screeningId ?? "", userId: "user_sam" });

      expect(w.attempts.rows[0]?.userId).toBe("user_sam");
    });

    /** @scenario "An account erased before its sign-up is linked keeps no attempt and no review" */
    it("deletes what the link wrote when the account was erased before the door linked it", async () => {
      const service = w.screening();
      const verdict = await w.screen({ email: "kim.lee@acme.io" });

      await service.link({ screeningId: verdict?.screeningId ?? "", userId: "user_kim" });

      expect(w.attempts.rows.some((row) => row.email === "kim.lee@acme.io")).toBe(false);
      expect(w.reviews.rows.has("user_kim")).toBe(false);
    });

    /** @scenario "The daily sweep deletes attempts older than 90 days" */
    it("deletes attempts older than 90 days and keeps the rest", async () => {
      w.clock = START.subtract({ hours: 91 * 24 });
      await w.screen({ email: "old@acme.io" });
      w.clock = START.subtract({ hours: 89 * 24 });
      await w.screen({ email: "new@acme.io" });
      w.clock = START;

      await expect(w.screening().sweep()).resolves.toBe(1);

      expect(w.attempts.rows.map((row) => row.email)).toEqual(["new@acme.io"]);
    });

    /** @scenario "Erasing an account deletes its attempts and every attempt for its address" */
    it("deletes an erased account's attempts and every attempt for its address", async () => {
      w.clock = START.subtract({ hours: 2 });
      await w.screen({ email: "sam.jones@acme.io" });
      w.clock = START;
      const linked = await w.screen({ email: "sam.jones@acme.io" });
      await w.screen({ email: "other@acme.io" });
      await w.screening().link({ screeningId: linked?.screeningId ?? "", userId: "user_sam" });

      await w.screening().eraseForUser({ userId: "user_sam" });

      expect(w.attempts.rows.map((row) => row.email)).toEqual(["other@acme.io"]);
    });

    /** @scenario "A screening that cannot be stored lets the person in" */
    it("drops the stored attempt when its fact cannot be sent, so the next sign-up screens anew", async () => {
      const service = w.screening();
      service.connect({
        screened: {
          send: async () => {
            throw new Error("queue unavailable");
          },
        },
        refused: { send: async () => undefined },
      });

      await expect(service.screen({ email: "sam.jones@acme.io", door: "email" })).resolves.toEqual({
        outcome: "failed",
      });
      expect(w.attempts.rows).toHaveLength(0);

      const again = await w.screen({ email: "sam.jones@acme.io" });
      expect(again?.screeningId).toBeDefined();
      expect(w.sent).toHaveLength(1);
      expect(w.attempts.rows).toHaveLength(1);
    });

    /** @scenario "A screening that cannot be stored lets the person in" */
    it("answers failed and reports it when the store is unreachable", async () => {
      const store = PrismaSignUpAttemptRepository.create(unreachableDatabase());

      const result = await w.screening({ store }).screen({
        email: "sam.jones@acme.io",
        door: "email",
      });

      expect(result).toEqual({ outcome: "failed" });
      expect(w.reported).toHaveLength(1);
      expect(w.sent).toHaveLength(0);
    }, 15_000);
  });

  describe("when the account is erased while the decision model is asked", () => {
    /** The erasure subscriber runs while the model is still answering: it finds nothing yet. */
    const erasedMidAnswer = ({
      service,
      runErasure = true,
    }: {
      service: SignUpScreeningService;
      runErasure?: boolean;
    }) => {
      w.answers(0.1);
      const answer = w.channel.reply;
      w.channel.reply = async (request) => {
        w.accounts.delete("user_sam");
        if (runErasure) await service.eraseForUser({ userId: "user_sam" });
        return answer(request);
      };
    };
    const namesSam = () =>
      w.attempts.rows.some((row) => row.userId === "user_sam" || row.email === "sam.jones@acme.io");

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it("keeps no attempt and no review from a company check", async () => {
      const service = w.screening({ mode: "enforce", modelMode: "watch" });
      erasedMidAnswer({ service });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(w.modelAsked()).toBe(1);
      expect(namesSam()).toBe(false);
      expect(w.reviews.rows.has("user_sam")).toBe(false);
    });

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it("keeps no attempt and no review from an existing account's first gated call", async () => {
      const service = w.screening({ mode: "enforce", modelMode: "watch" });
      erasedMidAnswer({ service });

      await w.heldBy(service).isUnderReview({ userId: "user_sam" });

      expect(w.modelAsked()).toBe(1);
      expect(namesSam()).toBe(false);
      expect(w.reviews.rows.has("user_sam")).toBe(false);
    });

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it("still deletes the company check's attempt when its review store is down", async () => {
      const reviewStore = PrismaSignUpReviewRepository.create(unreachableDatabase());
      const service = w.screening({ mode: "enforce", modelMode: "watch", reviewStore });
      erasedMidAnswer({ service, runErasure: false });

      await service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(w.modelAsked()).toBe(1);
      expect(namesSam()).toBe(false);
      expect(w.reported).not.toHaveLength(0);
    }, 15_000);

    const erasedPaths = {
      "company check": (service: SignUpScreeningService) =>
        service.screenCompany({ userId: "user_sam", companyName: "Northwind Traders" }),
      "existing account's first gated call": (service: SignUpScreeningService) =>
        w.heldBy(service).isUnderReview({ userId: "user_sam" }),
    };

    /** @scenario "An account erased while it is screened keeps no attempt and no review" */
    it.each(Object.keys(erasedPaths) as (keyof typeof erasedPaths)[])(
      "also deletes an older sign-up attempt for the address that was never linked, from the %s",
      async (path) => {
        w.clock = START.subtract({ hours: 1 });
        await w.screen({ email: "sam.jones@acme.io" });
        w.clock = START;
        const service = w.screening({ mode: "enforce", modelMode: "watch" });
        erasedMidAnswer({ service, runErasure: false });

        await erasedPaths[path](service);

        expect(w.attempts.rows).toHaveLength(0);
        expect(w.reviews.rows.has("user_sam")).toBe(false);
      },
    );
  });
});
