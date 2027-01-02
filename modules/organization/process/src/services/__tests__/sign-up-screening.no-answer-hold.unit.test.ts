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
