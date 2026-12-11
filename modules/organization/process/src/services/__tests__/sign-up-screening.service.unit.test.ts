import { beforeEach, describe, expect, it } from "vitest";

/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * SignUpScreeningService: the mode switch, the hard rules and the 30-minute reuse (ADR-223).
 */
import { screeningModeOf } from "../../rules/sign-up-screening.rules.ts";
import {
  ESTABLISHED_GITHUB,
  START,
  screeningWorld,
  type ScreeningWorld,
} from "./support/sign-up-screening-world.ts";

describe("SignUpScreeningService", () => {
  let w: ScreeningWorld;
  beforeEach(() => {
    w = screeningWorld();
  });

  describe("when SIGN_UP_SCREENING is unset", () => {
    /** @scenario "A self-hosted installation does not screen unless SIGN_UP_SCREENING turns it on" */
    it("screens nobody on a self-hosted installation", async () => {
      const mode = screeningModeOf({ setting: undefined, isSaas: false });

      const result = await w.screening({ mode }).screen({ email: "sam@acme.io", door: "email" });

      expect(mode).toBe("off");
      expect(result).toEqual({ outcome: "off" });
      expect(w.attempts.rows).toHaveLength(0);
      expect(w.sent).toHaveLength(0);
    });

    /** @scenario "LangWatch Cloud watches sign-ups when SIGN_UP_SCREENING is unset" */
    it("watches on LangWatch Cloud, and an explicit setting wins either way", () => {
      expect(screeningModeOf({ setting: undefined, isSaas: true })).toBe("watch");
      expect(screeningModeOf({ setting: "off", isSaas: true })).toBe("off");
      expect(screeningModeOf({ setting: "watch", isSaas: false })).toBe("watch");
    });
  });

  describe("when a social door names its provider", () => {
    /** @scenario "Google and passkey refusals are posted like the email door's" */
    it("keeps the provider before the screened fact is published", async () => {
      const seen: { screeningId: string; sentBefore: number }[] = [];
      await w.screening().screen(
        { email: "sam@acme.io", door: "social" },
        {
          beforePublish: async ({ screeningId }) => {
            seen.push({ screeningId, sentBefore: w.sent.length });
          },
        },
      );

      expect(seen).toEqual([{ screeningId: expect.any(String), sentBefore: 0 }]);
      expect(w.sent).toHaveLength(1);
    });
  });

  describe("when a hard rule matches the address", () => {
    /** @scenario "The screening lets a throwaway address through in watch mode and records that it would be refused" */
    it("allows a throwaway address and records the would-be refusal", async () => {
      const verdict = await w.screen({ email: "sam@mailinator.com" });

      expect(verdict?.allowed).toBe(true);
      expect(w.sent).toEqual([
        expect.objectContaining({
          decision: "refuse",
          decidedBy: "hard_rule",
          signalIds: ["throwaway_domain"],
          underReview: false,
        }),
      ]);
    });

    /** @scenario "A banned domain stays refused whatever good signs the address carries" */
    it("keeps a banned domain refused and never asks the model, even when the model would allow", async () => {
      w.answers(0.01);
      await w.banned.createAll({
        rows: [
          {
            id: "banned_1",
            domain: "spam-one.example",
            reason: null,
            bannedById: "user_ops",
            via: "ops",
            staffAccessRequestId: null,
            createdAt: START,
          },
        ],
      });

      const verdict = await w.screen(
        { email: "sam@spam-one.example", door: "social", providerFacts: ESTABLISHED_GITHUB },
        { modelMode: "enforce" },
      );

      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "hard_rule" });
      expect(verdict?.signalIds).toContain("banned_domain");
      expect(w.modelAsked()).toBe(0);
    });

    /** @scenario "An address on the let-in list is allowed before any rule" */
    it("allows an ADMIN_EMAILS address on a throwaway domain", async () => {
      w.adminEmails = ["ops@mailinator.com"];

      const verdict = await w.screen({ email: "Ops@Mailinator.com" });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "let_in", underReview: false });
    });

    /** @scenario "An invited address that would be refused is marked unsure and under review" */
    it("turns an invited address's refusal into unsure under review", async () => {
      w.invites.invites.push({
        email: "sam@mailinator.com",
        inviteCode: "code",
        status: "PENDING",
      });

      const verdict = await w.screen({ email: "sam@mailinator.com" });

      expect(verdict).toMatchObject({
        allowed: true,
        decision: "unsure",
        decidedBy: "hard_rule",
        underReview: true,
      });
      expect(verdict?.signalIds).toEqual(["throwaway_domain", "invited"]);
      expect(w.sent[0]).toMatchObject({ decision: "unsure", underReview: true });
    });
  });

  describe("when one address is screened again", () => {
    /** @scenario "A repeat screening within 30 minutes reuses the verdict and records nothing new" */
    it("returns the first verdict within 30 minutes and records nothing new", async () => {
      const first = await w.screen({ email: "xkqzvbt4471@gmail.com" });
      w.clock = START.add({ minutes: 10 });

      const again = await w.screen({ email: "XKQZVBT4471@gmail.com" });

      expect(again).toEqual(first);
      expect(w.sent).toHaveLength(1);
      expect(w.attempts.rows).toHaveLength(1);
    });

    /** @scenario "A screening older than 30 minutes is not reused" */
    it("screens anew after 30 minutes", async () => {
      const first = await w.screen({ email: "sam.jones@acme.io" });
      w.clock = START.add({ minutes: 31 });

      const again = await w.screen({ email: "sam.jones@acme.io" });

      expect(again?.screeningId).not.toBe(first?.screeningId);
      expect(w.sent).toHaveLength(2);
    });
  });
});
