/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * A new account the score allows is held on LangWatch Cloud when the decision model was asked and
 * could not answer (ADR-223 v26).
 */
import { instantEvalSkipped } from "@langwatch/instant-eval-judge-contract";
import type { SignUpModelNoAnswerReason } from "@langwatch/organization-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { holdWorld, type HoldWorld } from "./support/sign-up-review-hold-world.ts";
import {
  ESTABLISHED_GITHUB,
  screeningWorld,
  type ScreeningWorld,
} from "./support/sign-up-screening-world.ts";

const EMAIL = "sam.jones@acme.io";
const ENFORCED = { mode: "enforce", modelMode: "enforce" } as const;

describe("a decision model that could not answer", () => {
  let w: ScreeningWorld;
  let h: HoldWorld;
  const noAnswer = (reason: SignUpModelNoAnswerReason) => {
    h.decide = async () => ({ outcome: "no_answer", reason, prompt: null });
  };
  beforeEach(() => {
    w = screeningWorld();
    w.channel.reply = async () => instantEvalSkipped("classifier_failed");
    h = holdWorld();
    noAnswer("model_failed");
  });

  const verdictOf = async (
    options: Parameters<ScreeningWorld["screening"]>[0],
    request: Partial<Parameters<ReturnType<ScreeningWorld["screening"]>["screen"]>[0]> = {},
  ) => {
    const result = await w.screening(options).screen({ email: EMAIL, door: "email", ...request });
    if (result.outcome !== "screened") throw new Error(`no screening: ${result.outcome}`);
    return result.screening;
  };

  describe("when both switches are on enforce on LangWatch Cloud", () => {
    /** @scenario "On LangWatch Cloud in enforce, a new account the score allows is held when the decision model could not answer" */
    it.each(["model_failed", "model_timed_out", "model_capped", "prompt_unavailable"] as const)(
      "lets the person in and holds the account for %s, until staff accept it",
      async (reason) => {
        noAnswer(reason);
        const screening = await h.signUp({ email: EMAIL, userId: "user_sam", ...ENFORCED });
        const gate = h.hold(ENFORCED);

        expect(screening).toMatchObject({
          allowed: true,
          decision: "unsure",
          decidedBy: "score",
          underReview: true,
        });
        expect(h.screened[0]).toMatchObject({ modelReason: reason, underReview: true });
        await expect(gate.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
        await expect(gate.isUnderReview({ userId: "user_sam", runsCode: true })).resolves.toBe(
          true,
        );

        await h.accept({ userId: "user_sam" });

        await expect(gate.isUnderReview({ userId: "user_sam", runsCode: true })).resolves.toBe(
          false,
        );
      },
    );

    /** @scenario "On LangWatch Cloud in enforce, a new account the score allows is held when the decision model could not answer" */
    it("keeps the hold when the founder then creates a company the score allows", async () => {
      await h.signUp({ email: EMAIL, userId: "user_sam", ...ENFORCED });
      await h
        .screening(ENFORCED)
        .screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(h.screened[1]).toMatchObject({ door: "company", decision: "allow" });
      await expect(
        h.hold(ENFORCED).isUnderReview({ userId: "user_sam", runsCode: true }),
      ).resolves.toBe(true);
    });

    /** @scenario "Good signs keep a new account out of the hold when the decision model could not answer" */
    it("allows a let-in, invited, established GitHub or company Google address", async () => {
      const allowed = { decision: "allow", underReview: false };
      w.adminEmails.push("ops@acme.io");
      w.invites.invites.push({ email: "guest@acme.io", inviteCode: "code", status: "PENDING" });

      expect(await verdictOf(ENFORCED, { email: "ops@acme.io" })).toMatchObject(allowed);
      expect(await verdictOf(ENFORCED, { email: "guest@acme.io" })).toMatchObject(allowed);
      expect(
        await verdictOf(ENFORCED, {
          email: "dev@acme.io",
          door: "social",
          providerFacts: ESTABLISHED_GITHUB,
        }),
      ).toMatchObject(allowed);
      expect(
        await verdictOf(ENFORCED, {
          email: "ana@acme.io",
          door: "social",
          providerFacts: { googleHostedDomain: "acme.io" },
        }),
      ).toMatchObject(allowed);
      expect(
        await verdictOf(ENFORCED, {
          email: "ben@acme.io",
          door: "social",
          providerFacts: { googleHostedDomain: "other.example" },
        }),
      ).toMatchObject({ decision: "unsure", underReview: true });
    });

    /** @scenario "The hold for a missing answer never reaches an account made before it" */
    it("allows an account made before screening, and a founder who renames their company", async () => {
      h.accounts.set("user_old", { id: "user_old", email: EMAIL, name: "Sam Jones" });

      await expect(
        h.hold(ENFORCED).isUnderReview({ userId: "user_old", runsCode: true }),
      ).resolves.toBe(false);
      await h
        .screening(ENFORCED)
        .screenCompany({ userId: "user_old", companyName: "Northwind Traders" });

      expect(h.screened.map(({ door, decision }) => ({ door, decision }))).toEqual([
        { door: "existing", decision: "allow" },
        { door: "company", decision: "allow" },
      ]);
      await expect(
        h.hold(ENFORCED).isUnderReview({ userId: "user_old", runsCode: true }),
      ).resolves.toBe(false);
    });
  });

  describe("when the held sign-up was never linked to its account", () => {
    beforeEach(async () => {
      const service = h.screening(ENFORCED);
      const result = await service.screen({ email: EMAIL, door: "email" });
      if (result.outcome !== "screened") throw new Error(`no screening: ${result.outcome}`);
      h.accounts.set("user_sam", { id: "user_sam", email: EMAIL, name: null });
      h.clock = h.clock.add({ hours: 24 });
      h.decide = async () => ({
        outcome: "answered",
        answer: "allow",
        refuseProbability: 0.1,
        prompt: { handle: "screening/account-question", version: 1 },
      });
    });

    /** @scenario "A hold for a missing answer outlives a link to the account that was never written" */
    it("holds the account at its first gated door a day later, on the sign-up's screening", async () => {
      const gate = h.hold(ENFORCED);

      await expect(gate.isUnderReview({ userId: "user_sam" })).resolves.toBe(true);

      expect(h.screened).toHaveLength(1);
      await expect(h.reviews.find({ userId: "user_sam" })).resolves.toMatchObject({
        screeningId: h.screened[0]?.screeningId,
        underReview: true,
      });
      expect(h.accepted).toEqual([]);

      await h.accept({ userId: "user_sam" });
      await expect(gate.isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
    });

    /** @scenario "A hold for a missing answer outlives a link to the account that was never written" */
    it("holds the account when its founder creates a company the model allows", async () => {
      await h
        .screening(ENFORCED)
        .screenCompany({ userId: "user_sam", companyName: "Northwind Traders" });

      expect(h.accepted).toEqual([]);
      await expect(h.hold(ENFORCED).isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
    });

    /** @scenario "A hold for a missing answer outlives a link to the account that was never written" */
    it("lets the account through once it holds a paid seat", async () => {
      h.member({ userId: "user_sam", organizationId: "org_paid" });
      h.paidOrganizations.add("org_paid");

      await expect(h.hold(ENFORCED).isUnderReview({ userId: "user_sam" })).resolves.toBe(false);
    });
  });

  describe("when recording which account the sign-up made fails", () => {
    /** @scenario "A hold for a missing answer outlives a link to the account that was never written" */
    it("keeps the hold after the attempt is swept", async () => {
      h.attempts.linkUser = async () => {
        throw new Error("the attempt store is unreachable");
      };
      await h.signUp({ email: EMAIL, userId: "user_sam", ...ENFORCED });
      expect(h.reported).toHaveLength(1);

      h.clock = h.clock.add({ hours: 91 * 24 });
      await expect(h.screening(ENFORCED).sweep()).resolves.toBe(1);

      await expect(h.hold(ENFORCED).isUnderReview({ userId: "user_sam" })).resolves.toBe(true);
      expect(h.screened).toHaveLength(1);
    });
  });

  describe("when the held address signs up again within the reuse window", () => {
    /** @scenario "An invitation sent after a missing answer lets the same sign-up through" */
    it("answers from the same screening, and screens again only once the address is invited", async () => {
      const held = await verdictOf(ENFORCED);
      expect(held).toMatchObject({ decision: "unsure", underReview: true });
      expect((await verdictOf(ENFORCED)).screeningId).toBe(held.screeningId);
      expect(w.sent).toHaveLength(1);

      w.invites.invites.push({ email: EMAIL, inviteCode: "code", status: "PENDING" });

      expect(await verdictOf(ENFORCED)).toMatchObject({
        decision: "allow",
        signalIds: ["invited"],
        underReview: false,
      });
      expect(w.sent).toHaveLength(2);
    });
  });

  describe("when the hold is not meant to apply", () => {
    /** @scenario "The hold for a missing answer stays off outside LangWatch Cloud, in watch and without a model" */
    it.each([
      ["self-hosted", { ...ENFORCED, isSaas: false }],
      ["screening on watch", { mode: "watch", modelMode: "enforce" }],
      ["the model on watch", { mode: "enforce", modelMode: "watch" }],
      ["the model off", { mode: "enforce", modelMode: "off" }],
    ] as const)("leaves the score's allow standing: %s", async (_case, options) => {
      expect(await verdictOf(options)).toMatchObject({
        decision: "allow",
        decidedBy: "score",
        underReview: false,
      });
    });

    /** @scenario "The hold for a missing answer stays off outside LangWatch Cloud, in watch and without a model" */
    it("leaves the score's allow standing when the model has no key", async () => {
      noAnswer("model_unavailable");

      const screening = await h.signUp({ email: EMAIL, userId: "user_sam", ...ENFORCED });

      expect(screening).toMatchObject({ decision: "allow", underReview: false });
    });
  });
});
