/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * SignUpScreeningService past the hard rules: the score bands and the decision model (ADR-223 6).
 */
import { instantEvalSkipped } from "@langwatch/instant-eval-judge-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { screeningModeOf } from "../../rules/sign-up-screening.rules.ts";
import { PROMPT_SOURCE, PROMPT_WORDS } from "./support/sign-up-decision-prompt.ts";
import {
  ESTABLISHED_GITHUB,
  screeningWorld,
  type ScreeningWorld,
} from "./support/sign-up-screening-world.ts";

describe("SignUpScreeningService score and decision model", () => {
  let w: ScreeningWorld;
  beforeEach(() => {
    w = screeningWorld();
  });

  describe("when the person signs in with Google", () => {
    const signInLine = () =>
      w.channel.asked
        .at(-1)
        ?.text.split("\n")
        .find((line) => line.startsWith("sign-in: "));
    const instructions = () => w.channel.asked.at(-1)?.question.instructions;

    /** @scenario "The decision model is told when the person signed in with Google" */
    it.each([
      ["acme.io", "sign-in: Google Workspace account on the email's own domain"],
      ["other.example", "sign-in: Google account"],
      [undefined, "sign-in: Google account"],
    ])("tells the model of the account, hosted domain %s", async (googleHostedDomain, line) => {
      w.answers(0.9);

      const verdict = await w.screen(
        {
          email: "sam@acme.io",
          door: "social",
          provider: "google",
          providerFacts: { googleHostedDomain },
        },
        { modelMode: "enforce" },
      );

      expect(signInLine()).toBe(line);
      expect(instructions()).toBe(`${PROMPT_WORDS.instructions} ${PROMPT_WORDS.googleSignIn}`);
      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "model" });
    });

    /** @scenario "The decision model is told when the person signed in with Google" */
    it("has no sign-in line for GitHub or the email door", async () => {
      w.answers(0.1);

      await w.screen(
        { email: "sam@acme.io", door: "social", provider: "github" },
        { modelMode: "enforce" },
      );
      expect(signInLine()).toBeUndefined();

      await w.screen({ email: "kim@acme.io" }, { modelMode: "enforce" });
      expect(w.modelAsked()).toBe(2);
      expect(signInLine()).toBeUndefined();
      expect(instructions()).toBe(PROMPT_WORDS.instructions);
    });

    /** @scenario "A founder who signs in with Google is shown to the decision model so when they create a company" */
    it.each([
      ["Google", { provider: "google", providerAccountId: "1234" }],
      ["Google through Auth0", { provider: "auth0", providerAccountId: "google-oauth2|1234" }],
    ])(
      "tells the model of a founder's %s account, on a company and at a first gated door",
      async (_, account) => {
        w.answers(0.1);
        w.linkedAccounts = async () => [
          { provider: "credential", providerAccountId: "user_sam" },
          account,
        ];

        await w
          .screening({ modelMode: "enforce" })
          .screenCompany({ userId: "user_sam", companyName: "123" });
        expect(signInLine()).toBe("sign-in: Google account");

        await w.screening({ modelMode: "enforce" }).screenExisting({ userId: "user_sam" });
        expect(w.modelAsked()).toBe(2);
        expect(signInLine()).toBe("sign-in: Google account");
      },
    );

    /** @scenario "A founder who signs in with Google is shown to the decision model so when they create a company" */
    it("has no sign-in line for a founder whose Auth0 account is not Google's", async () => {
      w.answers(0.1);
      w.linkedAccounts = async () => [{ provider: "auth0", providerAccountId: "github|1234" }];

      await w
        .screening({ modelMode: "enforce" })
        .screenCompany({ userId: "user_sam", companyName: "123" });

      expect(w.modelAsked()).toBe(1);
      expect(signInLine()).toBeUndefined();
    });

    /** @scenario "A founder who signs in with Google is shown to the decision model so when they create a company" */
    it.each([
      ["cannot be read", () => Promise.reject(new Error("user is down"))],
      ["never come back", () => new Promise<never>(() => {})],
    ])("still asks, with no sign-in line, when the sign-in methods %s", async (_, read) => {
      w.answers(0.1);
      w.linkedAccounts = read;

      await w
        .screening({ modelMode: "enforce" })
        .screenCompany({ userId: "user_sam", companyName: "123" });

      expect(w.modelAsked()).toBe(1);
      expect(signInLine()).toBeUndefined();
      expect(w.reported).toHaveLength(1);
      expect(w.companyAttempt()).toMatchObject({ decision: "allow", decidedBy: "model" });
    });
  });

  describe("when no hard rule matches, so the score decides", () => {
    /** @scenario "A random-looking address with a numbered suffix scores past the refuse band" */
    it("refuses a random address with a numbered suffix", async () => {
      const verdict = await w.screen({ email: "xkqzvbt4471@gmail.com" });

      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "score" });
      expect(verdict?.signalIds).toEqual(["random_address", "numbered_suffix"]);
      expect(w.modelAsked()).toBe(0);
    });

    /** @scenario "An ordinary address scores under the allow band" */
    it("allows an ordinary address with no signals", async () => {
      const verdict = await w.screen({ email: "sam.jones@acme.io", name: "Sam Jones" });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "score", signalIds: [] });
      expect(w.modelAsked()).toBe(0);
      expect(w.sent[0]).not.toHaveProperty("modelReason");
    });

    /** @scenario "A first and last name joined by a separator is not read as one random run" */
    it("reads each part of a separated address on its own", async () => {
      const verdict = await w.screen({ email: "mark.schmidt88@gmail.com" });

      expect(verdict).toMatchObject({
        decision: "allow",
        decidedBy: "score",
        signalIds: ["numbered_suffix"],
      });
    });

    /** @scenario "SIGN_UP_SCREENING_MODEL has the screening switch's defaults" */
    it("asks the model in watch on LangWatch Cloud and not at all self-hosted when unset", () => {
      expect(screeningModeOf({ setting: undefined, isSaas: true })).toBe("watch");
      expect(screeningModeOf({ setting: undefined, isSaas: false })).toBe("off");
    });

    /** @scenario "With the decision model off, an address between the bands is unsure and no model is asked" */
    it("leaves an address between the bands unsure without asking when the model is off", async () => {
      const verdict = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "off" });

      expect(w.modelAsked()).toBe(0);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
      });
      expect(w.sent[0]).not.toHaveProperty("modelAnswer");
      expect(w.sent[0]).not.toHaveProperty("modelReason");
    });

    /** @scenario "In watch, the decision model is asked past the hard rules and the score still decides" */
    it("records the model's answer and probability in watch while the score decides", async () => {
      w.answers(0.1);

      const verdict = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "watch" });

      expect(w.modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
      });
      expect(w.sent[0]).toMatchObject({ modelAnswer: "allow", modelRefuseProbability: 0.1 });
      expect(w.sent[0]).not.toHaveProperty("modelReason");
    });

    /** @scenario "In enforce, the decision model is asked for every sign-up past the hard rules" */
    it("asks the model about an address the score would allow, and lets its refuse decide", async () => {
      w.answers(0.9);

      const verdict = await w.screen({ email: "sam.jones@acme.io" }, { modelMode: "enforce" });

      expect(w.modelAsked()).toBe(1);
      expect(verdict).toMatchObject({ decision: "refuse", decidedBy: "model", signalIds: [] });
      expect(w.sent[0]).toMatchObject({
        decision: "refuse",
        decidedBy: "model",
        modelAnswer: "refuse",
        modelRefuseProbability: 0.9,
      });
    });

    /** @scenario "In enforce, the decision model's allow lets an address between the bands in, never one past the refuse band" */
    it("lets the model's allow decide over a score between the bands, with no review", async () => {
      w.answers(0.2);

      const verdict = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({
        decision: "allow",
        decidedBy: "model",
        signalIds: ["random_address"],
        underReview: false,
      });
    });

    /** @scenario "In enforce, the decision model's allow lets an address between the bands in, never one past the refuse band" */
    it("reads the model's allow over a score past the refuse band as unsure, held for staff", async () => {
      w.answers(0.2);

      const verdict = await w.screen({ email: "xkqzvbt4471@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "model",
        signalIds: ["random_address", "numbered_suffix"],
        underReview: true,
      });
      expect(w.sent[0]).toMatchObject({ modelAnswer: "allow", modelRefuseProbability: 0.2 });
    });

    /** @scenario "In enforce, a probability of refuse between the bands is unsure and held for staff" */
    it("holds a sign-up the model is unsure of for staff to decide, and lets the person in", async () => {
      w.answers(0.6);

      const verdict = await w.screen({ email: "sam.jones@acme.io" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({
        allowed: true,
        decision: "unsure",
        decidedBy: "model",
        underReview: true,
      });
      expect(w.sent[0]).toMatchObject({ modelAnswer: "unsure", modelRefuseProbability: 0.6 });
    });

    /** @scenario "The screened fact records the prompt version the model was asked in" */
    it("records the prompt's handle and version on the screened fact, never its words", async () => {
      w.answers(0.1);

      await w.screen({ email: "sam.jones@acme.io" }, { modelMode: "enforce" });

      expect(w.sent[0]).toMatchObject({
        promptHandle: "screening/account-question",
        promptVersion: 2,
        mode: "watch",
      });
      expect(JSON.stringify(w.sent[0])).not.toContain("real person");
    });

    /** @scenario "A missing prompt leaves the score's bands to decide" */
    it("lets the score's bands decide when no good copy of the prompt can be read", async () => {
      w.prompts.channel.unpublish(PROMPT_SOURCE);

      const allowed = await w.screen({ email: "sam.jones@acme.io" }, { modelMode: "enforce" });
      const unsure = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(w.modelAsked()).toBe(0);
      expect(allowed).toMatchObject({ decision: "allow", decidedBy: "score", underReview: false });
      expect(unsure).toMatchObject({ decision: "unsure", decidedBy: "score", underReview: true });
      expect(w.sent[0]).toMatchObject({ modelReason: "prompt_unavailable" });
      expect(w.sent[0]).not.toHaveProperty("promptVersion");
      expect(w.reported).toHaveLength(1);
    });

    /** @scenario "In enforce, the decision model's refuse is recorded and watch mode still lets the person in" */
    it("records the model's refuse in enforce and still lets the person in under watch", async () => {
      w.answers(0.8);

      const verdict = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ allowed: true, decision: "refuse", decidedBy: "model" });
      expect(w.sent[0]).toMatchObject({ decision: "refuse", modelAnswer: "refuse" });
    });

    /** @scenario "The hard rules run before the decision model, which never reverses them" */
    it("never asks the model about a throwaway address", async () => {
      w.answers(0.01);

      const verdict = await w.screen({ email: "sam@mailinator.com" }, { modelMode: "enforce" });

      expect(w.modelAsked()).toBe(0);
      expect(verdict).toMatchObject({
        decision: "refuse",
        decidedBy: "hard_rule",
        signalIds: ["throwaway_domain"],
      });
    });

    /** @scenario "An invited address the decision model would refuse is unsure and under review" */
    it("turns the model's refuse of an invited address into unsure under review", async () => {
      w.invites.invites.push({
        email: "xkqzvbt4471@gmail.com",
        inviteCode: "code",
        status: "PENDING",
      });
      w.answers(0.9);

      const verdict = await w.screen({ email: "xkqzvbt4471@gmail.com" }, { modelMode: "enforce" });

      expect(w.modelAsked()).toBe(1);
      expect(verdict).toMatchObject({
        decision: "unsure",
        decidedBy: "model",
        signalIds: ["random_address", "numbered_suffix", "invited"],
        underReview: true,
      });
      expect(w.sent[0]).toMatchObject({ modelAnswer: "refuse", modelRefuseProbability: 0.9 });
    });

    /** @scenario "A decision model that does not answer within 2 seconds leaves the score's bands to decide" */
    it("lets the score's bands decide when the model gave up on time", async () => {
      w.channel.reply = async () => {
        throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      };

      const unsure = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });
      const allowed = await w.screen({ email: "sam.jones@acme.io" }, { modelMode: "enforce" });

      expect(unsure).toMatchObject({ allowed: true, decision: "unsure", decidedBy: "score" });
      expect(allowed).toMatchObject({ decision: "allow", decidedBy: "score", underReview: false });
      expect(w.sent[0]).toMatchObject({ decision: "unsure", modelReason: "model_timed_out" });
      expect(w.sent[0]).not.toHaveProperty("modelAnswer");
    });

    /** @scenario "A decision model that fails leaves the score's bands to decide and is reported" */
    it("lets the score's bands decide when the classifier fails, and reports it", async () => {
      w.channel.reply = async () => instantEvalSkipped("classifier_failed");

      const unsure = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });
      const refused = await w.screen({ email: "xkqzvbt4471@gmail.com" }, { modelMode: "enforce" });

      expect(unsure).toMatchObject({ allowed: true, decision: "unsure", decidedBy: "score" });
      expect(refused).toMatchObject({ allowed: true, decision: "refuse", decidedBy: "score" });
      expect(w.sent[0]).toMatchObject({ modelReason: "model_failed" });
      expect(w.reported).toHaveLength(2);
    });

    /** @scenario "A rate-limited classifier leaves the score's bands to decide" */
    it("lets the score's bands decide when the classifier's rate is spent", async () => {
      w.channel.reply = async () => instantEvalSkipped("classifier_rate_limited");

      const verdict = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ decision: "unsure", decidedBy: "score", underReview: true });
      expect(w.sent[0]).toMatchObject({ modelReason: "model_capped" });
    });

    /** @scenario "A decision model that is not configured is unavailable" */
    it("lets the score's bands decide when the decision model is not configured", async () => {
      const verdict = await w.screen({ email: "xkqzvbtw@gmail.com" }, { modelMode: "enforce" });

      expect(verdict).toMatchObject({ decision: "unsure", decidedBy: "score" });
      expect(w.sent[0]).toMatchObject({ modelReason: "model_unavailable" });
    });

    /** @scenario "An established GitHub account weighs against a random-looking address" */
    it("allows a random address behind an established GitHub account", async () => {
      const verdict = await w.screen({
        email: "xkqzvbtw@gmail.com",
        door: "social",
        providerFacts: ESTABLISHED_GITHUB,
      });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "score" });
      expect(verdict?.signalIds).toEqual(["random_address", "established_github"]);
    });

    /** @scenario "A company Google Workspace domain weighs against a random-looking address" */
    it("allows a random address on the Google profile's own hosted domain", async () => {
      const verdict = await w.screen({
        email: "xkqzvbtw@acme.io",
        door: "social",
        providerFacts: { googleHostedDomain: "acme.io" },
      });

      expect(verdict).toMatchObject({ decision: "allow", decidedBy: "score" });
      expect(verdict?.signalIds).toEqual(["random_address", "company_google_domain"]);
    });
  });
});
