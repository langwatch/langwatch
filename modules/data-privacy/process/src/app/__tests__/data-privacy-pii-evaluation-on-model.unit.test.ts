/**
 * @vitest-environment node
 * An evaluator's text checked on the PII model through the whole module: routed by plan, the
 * model or nothing called, never Presidio, and the priced facts the spend pipeline stores.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import { presidioDetectionBody } from "../../rules/presidio-exchange.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;

/** 40 characters, holding one email address. */
const TEXT = "Reach me at ana@example.com any weekday.";
const EMAIL = /[a-z]+@example\.com/g;

const permissions = createApiFixture<AuthzApi>({
  checkScopeLineage: async () => ({ kind: "consistent" }),
});

const FREE_FLAG = "release_pii_redaction_model_free";

const CHECK = {
  projectId: PROJECT_ID,
  text: TEXT,
  entities: ["email_address", "phone_number"],
  minThreshold: 0.5,
} as const;

/** The model as a fake that finds every example.com address in each text it is sent. */
function emailFinderAnswer(request: PiiDetectionRequest): PiiDetectionOutcome {
  return {
    kind: "detected",
    results: request.texts.map((text) => {
      const results = [...text.matchAll(EMAIL)].map((match) => ({
        entity_type: "EMAIL_ADDRESS",
        score: 1,
        start: match.index,
        end: match.index + match[0].length,
      }));
      return {
        status: "processed" as const,
        score: results.length,
        passed: results.length === 0,
        raw_response: { results, anonymized: text.replace(EMAIL, "<EMAIL_ADDRESS>") },
      };
    }),
  };
}

type Organization = {
  /** On Cloud, whether it is on a paid plan; self-hosted, whether it holds the licence. */
  paid?: boolean;
  selfHosted?: boolean;
  /** Whether it is on the PII redaction free list. */
  freeListed?: boolean;
  /** Whether the deployment names a PII model at all. */
  modelConfigured?: boolean;
  /** How the first calls fail, in order; later calls are answered by the fake model. */
  failures?: ("refused" | "aborted" | "unlisted")[];
};

/** One organization, the model a fake, Presidio watched, and its spend stored. */
async function organization({
  paid = true,
  selfHosted = false,
  freeListed = false,
  modelConfigured = true,
  failures = [],
}: Organization = {}) {
  const sent: PiiDetectionRequest[] = [];
  const pending = [...failures];
  const modelChannel = {
    splits: true as const,
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => {
      if (!modelConfigured) return { kind: "not_configured" };
      if (request.texts.length === 0) return { kind: "detected", results: [] };
      sent.push(request);
      const failure = pending.shift();
      if (failure === "unlisted") {
        return {
          kind: "detected",
          results: [{ status: "processed", raw_response: { anonymized: "x" } }],
        };
      }
      if (failure !== undefined) {
        const error = new Error("the model call failed");
        error.name = failure === "aborted" ? "AbortError" : "Error";
        throw error;
      }
      return emailFinderAnswer(request);
    },
  };
  const presidio = MemoryPresidioChannel.create({ endpoint: "http://langevals:5562" });
  const flagReads: string[] = [];
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => {
          flagReads.push(key);
          return freeListed && key === FREE_FLAG;
        },
      }),
      permissions,
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () =>
          (selfHosted
            ? { type: paid ? "ENTERPRISE" : "OPEN_SOURCE", free: !paid }
            : { type: paid ? "GROWTH" : "FREE", free: !paid }) as never,
      }),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => false,
      }),
    },
    settings: {
      isSaas: !selfHosted,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
    },
    channels: async () => ({
      presidio,
      piiRedactionModel: modelChannel,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  app.connectSpendCommands(eventing.register(app.spendPipeline()).commands);

  const priced = async (): Promise<PiiRedactionSpendPricedEventData[]> => {
    const events = await eventStore.getEvents({
      aggregateId: ORGANIZATION_ID,
      context: { tenantId: createTenantId(ORGANIZATION_ID) },
      aggregateType: PII_REDACTION_SPEND_AGGREGATE_TYPE,
    });
    return events.map((event) => piiRedactionSpendPricedEventDataSchema.parse(event.data));
  };
  const presidioCalls = () => presidio.batches.filter((batch) => batch.texts.length > 0);
  return { app, priced, modelCalls: () => sent, presidioCalls, flagReads };
}

describe("given an evaluator text checked on the PII model", () => {
  describe("when a Cloud organization is on a paid plan", () => {
    /** @scenario "A paid organization's evaluator text is answered by the model and billed per character" */
    it("answers with the model's findings and prices the text's characters", async () => {
      const org = await organization();

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({
        kind: "answered",
        findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 12, end: 27 }],
        anonymized: "Reach me at <EMAIL_ADDRESS> any weekday.",
      });
      expect(org.modelCalls()).toHaveLength(1);
      expect(org.presidioCalls()).toEqual([]);
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        characters: 40,
        texts: 1,
        priceNanoUsd: 20_000,
        rateVersion: "pii_redaction@500nano_per_char",
        model: "pii-redaction-model",
      });
    });

    /** @scenario "No model flag or price acceptance is asked for an evaluator check" */
    it("routes and bills without the model flag or an accepted price", async () => {
      const org = await organization();

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer.kind).toBe("answered");
      expect(org.flagReads).toEqual([FREE_FLAG]);
      expect((await org.priced())[0]?.priceNanoUsd).toBe(20_000);
    });

    /** @scenario "Two checks of the same text are billed as two calls" */
    it("bills two checks of the same text as two calls", async () => {
      const org = await organization();

      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel(CHECK);

      const facts = await org.priced();
      expect(facts).toHaveLength(2);
      expect(facts[0]?.requestId).not.toBe(facts[1]?.requestId);
    });

    it("bills a retried evaluation, carrying its own key, once", async () => {
      const org = await organization();

      await org.app.evaluatePiiOnModel({ ...CHECK, requestKey: "evaluation-1" });
      await org.app.evaluatePiiOnModel({ ...CHECK, requestKey: "evaluation-1" });

      const facts = await org.priced();
      expect(new Set(facts.map((fact) => fact.requestId)).size).toBe(1);
    });

    /** @scenario "The evaluator's own entities and threshold are what the model is asked for" */
    it("asks the model for the evaluator's entities at its threshold", async () => {
      const org = await organization();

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
      const org = await organization({ selfHosted: true });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer.kind).toBe("answered");
      const [fact] = await org.priced();
      expect(fact).toMatchObject({ characters: 40, priceNanoUsd: 0 });
    });
  });

  describe("when a Cloud organization is on the free list", () => {
    /** @scenario "A free-listed organization without a paid plan runs the PII evaluator at price zero" */
    it("answers an organization on the free plan and records the call at price zero", async () => {
      const org = await organization({ paid: false, freeListed: true });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer.kind).toBe("answered");
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ characters: 40, priceNanoUsd: 0 });
    });

    /** @scenario "A free-listed organization on a paid plan is not charged for the PII evaluator" */
    it("records a paid organization's call at price zero", async () => {
      const org = await organization({ freeListed: true });

      await org.app.evaluatePiiOnModel(CHECK);

      expect((await org.priced())[0]).toMatchObject({ characters: 40, priceNanoUsd: 0 });
    });

    /** @scenario "A free-listed organization sees the PII evaluator as available" */
    it("tells the picker the evaluator is available, and not without the list", async () => {
      const listed = await organization({ paid: false, freeListed: true });
      const unlisted = await organization({ paid: false });

      const access = { projectId: PROJECT_ID };
      expect(await listed.app.getPiiEvaluationAccess(access)).toEqual({ kind: "available" });
      expect(await unlisted.app.getPiiEvaluationAccess(access)).toEqual({
        kind: "plan_required",
        selfHosted: false,
      });
    });

    /** @scenario "The free list is read once a minute for an organization's evaluator checks" */
    it("reads the free list once for two checks", async () => {
      const org = await organization({ paid: false, freeListed: true });

      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel(CHECK);

      expect(org.flagReads).toEqual([FREE_FLAG]);
    });
  });

  describe("when the organization has no paid plan", () => {
    /** @scenario "A Cloud organization on the free plan is refused with an upgrade error" */
    it("refuses with pii_model_plan_required, calls nothing and records nothing", async () => {
      const org = await organization({ paid: false });

      await expect(org.app.evaluatePiiOnModel(CHECK)).rejects.toMatchObject({
        code: "pii_model_plan_required",
        httpStatus: 402,
      });
      expect(org.modelCalls()).toEqual([]);
      expect(org.presidioCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A self-hosted organization without the Enterprise licence is refused with an upgrade error" */
    it("refuses an unlicensed self-hosted organization with pii_model_plan_required", async () => {
      const org = await organization({ paid: false, selfHosted: true });

      await expect(org.app.evaluatePiiOnModel(CHECK)).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
      expect(org.modelCalls()).toEqual([]);
    });
  });

  describe("when the model does not answer", () => {
    /** @scenario "A model failure ends the check in error and is not billed" */
    it("answers failed, records nothing and never calls Presidio", async () => {
      const org = await organization({ failures: ["refused"] });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "error" });
      expect(org.modelCalls()).toHaveLength(1);
      expect(org.presidioCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A timeout opens the breaker, so the next check fails without a call" */
    it("fails the next check without a call after the model timed out", async () => {
      const org = await organization({ failures: ["aborted"] });

      const first = await org.app.evaluatePiiOnModel(CHECK);
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(first).toEqual({ kind: "failed", reason: "timeout" });
      expect(next).toEqual({ kind: "failed", reason: "breaker_open" });
      expect(org.modelCalls()).toHaveLength(1);
      expect(org.presidioCalls()).toEqual([]);
    });

    /** @scenario "A check past the caller's deadline fails as a timeout and leaves the breaker alone" */
    it("fails a check past the caller's deadline as a timeout and keeps calling the model", async () => {
      const org = await organization({ failures: ["aborted"] });
      const cancelled = new AbortController();
      cancelled.abort();

      const first = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(first).toEqual({ kind: "failed", reason: "timeout" });
      expect(next.kind).toBe("answered");
      expect(org.modelCalls()).toHaveLength(2);
    });

    it("answers failed when the model sends no list of findings", async () => {
      const org = await organization({ failures: ["unlisted"] });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "error" });
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A deployment without the model fails the check" */
    it("answers failed as not configured when the deployment names no model", async () => {
      const org = await organization({ modelConfigured: false });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "failed", reason: "not_configured" });
      expect(org.presidioCalls()).toEqual([]);
    });
  });

  describe("when the text reaches 1,000,000 characters", () => {
    /** @scenario "A text over 1,000,000 characters is refused as too long" */
    it("refuses one character more, calls nothing and records nothing", async () => {
      const org = await organization();

      await expect(
        org.app.evaluatePiiOnModel({ ...CHECK, text: "x".repeat(1_000_001) }),
      ).rejects.toMatchObject({ code: "pii_text_too_long", httpStatus: 413 });
      expect(org.modelCalls()).toEqual([]);
      expect(org.presidioCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A text of exactly 1,000,000 characters is checked" */
    it("checks exactly 1,000,000 characters and bills them all", async () => {
      const org = await organization();
      const text = "word ".repeat(200_000);
      expect(text).toHaveLength(1_000_000);

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      expect(answer.kind).toBe("answered");
      expect((await org.priced())[0]).toMatchObject({ characters: 1_000_000 });
    });
  });

  describe("when the text is over 8,000 characters", () => {
    /** @scenario "A long evaluator text is split into pieces and their findings are merged" */
    it("sends it in pieces and merges every piece's findings in the text's offsets", async () => {
      const org = await organization();
      const filler = (words: number) => "lorem ipsum ".repeat(words);
      const text = [
        "ana@example.com ",
        filler(520),
        "bob@example.com ",
        filler(500),
        "eve@example.com",
      ].join("");
      expect(text.length).toBeGreaterThan(12_000);

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      const pieces = org.modelCalls().flatMap((call) => call.texts);
      expect(pieces.length).toBeGreaterThan(2);
      expect(pieces.every((piece) => piece.length <= 4_000)).toBe(true);
      expect(answer).toMatchObject({ kind: "answered" });
      if (answer.kind !== "answered") return;
      expect(answer.findings.map((finding) => text.slice(finding.start, finding.end))).toEqual([
        "ana@example.com",
        "bob@example.com",
        "eve@example.com",
      ]);
      expect(answer.anonymized?.match(/<EMAIL_ADDRESS>/g)).toHaveLength(3);
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ characters: text.length, priceNanoUsd: text.length * 500 });
    });

    /** @scenario "A long text is checked in as many pieces as it needs" */
    it("checks a 100,000-character text in pieces and bills every character", async () => {
      const org = await organization();
      const text = `${"lorem ipsum ".repeat(8_400)}zed@example.com`;
      expect(text.length).toBeGreaterThan(100_000);

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      const pieces = org.modelCalls().flatMap((call) => call.texts);
      expect(pieces.length).toBeGreaterThan(25);
      expect(pieces.every((piece) => piece.length <= 4_000)).toBe(true);
      expect(answer).toMatchObject({ kind: "answered" });
      if (answer.kind !== "answered") return;
      expect(answer.findings.map((finding) => text.slice(finding.start, finding.end))).toEqual([
        "zed@example.com",
      ]);
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ characters: text.length, priceNanoUsd: text.length * 500 });
      expect(org.presidioCalls()).toEqual([]);
    });
  });
});
