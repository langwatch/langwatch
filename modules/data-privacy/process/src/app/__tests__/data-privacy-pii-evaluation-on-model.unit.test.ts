/**
 * @vitest-environment node
 * An evaluator's text routed to the PII model by plan, through the whole module, and the priced
 * facts the spend pipeline stores.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";
import { presidioDetectionBody } from "../../rules/presidio-exchange.rules.ts";

/** 40 characters, holding one email address. */
const TEXT = "Reach me at ana@example.com any weekday.";

const FREE_FLAG = "release_pii_redaction_model_free";

const CHECK = {
  projectId: "project-1",
  text: TEXT,
  entities: ["email_address", "phone_number"],
  minThreshold: 0.5,
} as const;

describe("given an evaluator text checked on the PII model", () => {
  describe("when a Cloud organization is on a paid plan", () => {
    /** @scenario "A paid organization's evaluator text is answered by the model and billed per character" */
    it("answers with the model's findings and prices the text's characters", async () => {
      const org = await dataPrivacyOverMemory();

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({
        kind: "answered",
        findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 12, end: 27 }],
        anonymized: "Reach me at <EMAIL_ADDRESS> any weekday.",
        priceUsd: expect.closeTo(40 * 0.0000005, 12),
      });
      expect(org.modelCalls()).toHaveLength(1);
      expect(org.presidioCalls()).toEqual([]);
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        organizationId: "organization-1",
        projectId: "project-1",
        characters: 40,
        texts: 1,
        priceNanoUsd: 20_000,
        rateVersion: "pii_redaction@500nano_per_char",
        model: "langwatch/pii-redaction-1",
      });
    });

    /** @scenario "An evaluator check is tallied apart from trace masking" */
    it("tallies the check as one evaluator batch with its characters and one call", async () => {
      const org = await dataPrivacyOverMemory();

      await org.app.evaluatePiiOnModel(CHECK);

      const usage = await org.app.findPiiRedactionUsage({ since: 0, until: Date.now() + 1 });
      expect(usage).toEqual([
        expect.objectContaining({
          organizationId: "organization-1",
          use: "evaluator",
          outcome: "ok",
          batches: 1,
          texts: 1,
          characters: 40,
          calls: 1,
          heldTexts: 0,
          heldCalls: 0,
          oversizedBatches: 0,
        }),
      ]);
      await expect(
        org.app.countPiiRedactionOutcomes({ since: 0, until: Date.now() + 1 }),
      ).resolves.toEqual([]);
    });

    /** @scenario "No model flag or price acceptance is asked for an evaluator check" */
    it("routes and bills without the model flag or an accepted price", async () => {
      const org = await dataPrivacyOverMemory();

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer.kind).toBe("answered");
      expect(org.flagReads).toEqual([FREE_FLAG]);
      expect((await org.priced())[0]?.priceNanoUsd).toBe(20_000);
    });

    /** @scenario "Two checks of the same text are billed as two calls" */
    it("bills two checks of the same text as two calls", async () => {
      const org = await dataPrivacyOverMemory();

      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel(CHECK);

      const facts = await org.priced();
      expect(facts).toHaveLength(2);
      expect(facts[0]?.requestId).not.toBe(facts[1]?.requestId);
    });

    it("bills a retried evaluation, carrying its own key, once", async () => {
      const org = await dataPrivacyOverMemory();

      await org.app.evaluatePiiOnModel({ ...CHECK, requestKey: "evaluation-1" });
      await org.app.evaluatePiiOnModel({ ...CHECK, requestKey: "evaluation-1" });

      expect(await org.priced()).toHaveLength(1);
    });

    /** @scenario "The evaluator's own entities and threshold are what the model is asked for" */
    it("asks the model for the evaluator's entities at its threshold", async () => {
      const org = await dataPrivacyOverMemory();

      await org.app.evaluatePiiOnModel({
        ...CHECK,
        entities: ["email_address"],
        minThreshold: 0.8,
      });

      const [sent] = org.modelCalls();
      expect(sent).toMatchObject({ entities: ["email_address"], minThreshold: 0.8 });
      const body = JSON.parse(presidioDetectionBody(sent!));
      expect(body.settings.min_threshold).toBe(0.8);
      expect(body.settings.entities.email_address).toBe(true);
      expect(body.settings.entities.phone_number).toBe(false);
    });
  });

  describe("when a self-hosted organization holds the Enterprise licence", () => {
    /** @scenario "A licensed self-hosted organization's check runs on the model unpriced" */
    it("answers from the model and records the call at price zero", async () => {
      const org = await dataPrivacyOverMemory({ selfHosted: true });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toMatchObject({ kind: "answered", priceUsd: 0 });
      const [fact] = await org.priced();
      expect(fact).toMatchObject({ characters: 40, priceNanoUsd: 0 });
    });
  });

  describe("when a Cloud organization is on the free list", () => {
    /** @scenario "A free-listed organization without a paid plan runs the PII evaluator at price zero" */
    it("answers an organization on the free plan and records the call at price zero", async () => {
      const org = await dataPrivacyOverMemory({ paid: false, freeListed: true });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toMatchObject({ kind: "answered", priceUsd: 0 });
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ characters: 40, priceNanoUsd: 0 });
    });

    /** @scenario "A free-listed organization on a paid plan is not charged for the PII evaluator" */
    it("records a paid organization's call at price zero", async () => {
      const org = await dataPrivacyOverMemory({ freeListed: true });

      await org.app.evaluatePiiOnModel(CHECK);

      expect((await org.priced())[0]).toMatchObject({ characters: 40, priceNanoUsd: 0 });
    });

    /** @scenario "A free-listed organization sees the PII evaluator as available" */
    it("tells the picker the evaluator is available, and not without the list", async () => {
      const listed = await dataPrivacyOverMemory({ paid: false, freeListed: true });
      const unlisted = await dataPrivacyOverMemory({ paid: false });

      const access = { projectId: "project-1" };
      expect(await listed.app.getPiiEvaluationAccess(access)).toEqual({ kind: "available" });
      expect(await unlisted.app.getPiiEvaluationAccess(access)).toEqual({
        kind: "plan_required",
        selfHosted: false,
      });
    });

    /** @scenario "The free list is read once a minute for an organization's evaluator checks" */
    it("reads the free list once for two checks", async () => {
      const org = await dataPrivacyOverMemory({ paid: false, freeListed: true });

      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel(CHECK);

      expect(org.flagReads).toEqual([FREE_FLAG]);
    });
  });

  describe("when the organization has no paid plan", () => {
    /** @scenario "A Cloud organization on the free plan is refused with an upgrade error" */
    it("refuses with pii_model_plan_required, calls nothing and records nothing", async () => {
      const org = await dataPrivacyOverMemory({ paid: false });

      await expect(org.app.evaluatePiiOnModel(CHECK)).rejects.toMatchObject({
        code: "pii_model_plan_required",
        httpStatus: 402,
      });
      expect(org.modelCalls()).toEqual([]);
      expect(org.presidioCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "An organization without a plan is refused whatever the text" */
    it.each(["", " \n\t"])("refuses the blank text %j too", async (text) => {
      const org = await dataPrivacyOverMemory({ paid: false });

      await expect(org.app.evaluatePiiOnModel({ ...CHECK, text })).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
      expect(org.modelCalls()).toEqual([]);
    });

    /** @scenario "A self-hosted organization without the Enterprise licence is refused with an upgrade error" */
    it("refuses an unlicensed self-hosted organization with pii_model_plan_required", async () => {
      const org = await dataPrivacyOverMemory({ paid: false, selfHosted: true });

      await expect(org.app.evaluatePiiOnModel(CHECK)).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
      expect(org.modelCalls()).toEqual([]);
    });
  });
});
