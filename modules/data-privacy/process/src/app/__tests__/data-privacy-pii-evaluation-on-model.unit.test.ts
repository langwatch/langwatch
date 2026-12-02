/**
 * @vitest-environment node
 * An evaluator's text checked on the PII redaction model through the whole module: routed as a
 * Strict batch, the model or nothing called, and the priced facts the spend pipeline stores.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { PiiDetectionOutcome } from "@langwatch/evaluation-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { presidioDetectionBody } from "../../rules/presidio-exchange.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;

/** 40 characters, holding one email address. */
const TEXT = "Reach me at ana@example.com any weekday.";

const MODEL_ANSWER: PiiDetectionOutcome = {
  kind: "detected",
  results: [
    {
      status: "processed",
      score: 1,
      passed: false,
      raw_response: {
        results: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 12, end: 27 }],
        anonymized: "Reach me at <EMAIL_ADDRESS> any weekday.",
      },
    },
  ],
};

const permissions = createApiFixture<AuthzApi>({
  checkScopeLineage: async () => ({ kind: "consistent" }),
});
const entitlements = createApiFixture<EntitlementApi>();

const CHECK = {
  projectId: PROJECT_ID,
  text: TEXT,
  entities: ["email_address", "phone_number"],
  minThreshold: 0.5,
} as const;

/** One Cloud organization, the model flag `flagged`, and its spend stored. */
async function cloudOrganization({
  flagged = true,
  free = false,
  accepted = true,
  answers = [MODEL_ANSWER],
  failures = [],
}: {
  flagged?: boolean;
  free?: boolean;
  accepted?: boolean;
  answers?: PiiDetectionOutcome[];
  /** How the first calls fail, in order; later calls are answered from `answers`. */
  failures?: ("refused" | "aborted")[];
} = {}) {
  const model = MemoryPresidioChannel.create({ endpoint: "http://pii-redaction-model:8080" });
  for (const answer of answers) model.answerWith(answer);
  const pending = [...failures];
  const modelChannel = {
    detect: async (input: Parameters<MemoryPresidioChannel["detect"]>[0]) => {
      const failure = input.texts.length === 0 ? undefined : pending.shift();
      if (failure === undefined) return model.detect(input);
      model.batches.push(input);
      const error = new Error("the model call failed");
      error.name = failure === "aborted" ? "AbortError" : "Error";
      throw error;
    },
  };
  const presidio = MemoryPresidioChannel.create({ endpoint: "http://langevals:5562" });
  const flags = new Set([
    ...(flagged ? [PII_REDACTION_MODEL_FLAG] : []),
    ...(free ? [PII_REDACTION_MODEL_FREE_FLAG] : []),
  ]);
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async (key) => flags.has(key) }),
      permissions,
      entitlements,
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => accepted,
      }),
    },
    settings: {
      isSaas: true,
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
  // The empty batch is the configured probe, not a call.
  const modelCalls = () => model.batches.filter((batch) => batch.texts.length > 0);
  const presidioCalls = () => presidio.batches.filter((batch) => batch.texts.length > 0);
  return { app, priced, modelCalls, presidioCalls };
}

describe("given an evaluator text checked on the PII redaction model", () => {
  describe("when a paying Cloud organization is routed to the model", () => {
    /** @scenario "A routed organization's evaluator text is answered by the model and billed per character" */
    it("answers with the model's findings and prices the text's characters", async () => {
      const org = await cloudOrganization();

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

    /** @scenario "Two checks of the same text are billed as two calls" */
    it("bills two checks of the same text as two calls", async () => {
      const org = await cloudOrganization({ answers: [MODEL_ANSWER, MODEL_ANSWER] });

      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel(CHECK);

      const facts = await org.priced();
      expect(facts).toHaveLength(2);
      expect(facts[0]?.requestId).not.toBe(facts[1]?.requestId);
    });

    it("bills a retried evaluation, carrying its own key, once", async () => {
      const org = await cloudOrganization({ answers: [MODEL_ANSWER, MODEL_ANSWER] });

      await org.app.evaluatePiiOnModel({ ...CHECK, requestKey: "evaluation-1" });
      await org.app.evaluatePiiOnModel({ ...CHECK, requestKey: "evaluation-1" });

      const facts = await org.priced();
      expect(new Set(facts.map((fact) => fact.requestId)).size).toBe(1);
    });

    /** @scenario "The evaluator's own entities and threshold are what the model is asked for" */
    it("asks the model for the evaluator's entities at its threshold", async () => {
      const org = await cloudOrganization();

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

  describe("when the organization is on the free list", () => {
    /** @scenario "A free-list organization's evaluator call is recorded at price zero" */
    it("answers from the model and records the call at price zero, our cost kept", async () => {
      const org = await cloudOrganization({ free: true, accepted: false });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer.kind).toBe("answered");
      const [fact] = await org.priced();
      expect(fact).toMatchObject({ characters: 40, priceNanoUsd: 0 });
      expect(fact?.costNanoUsd).toBeGreaterThan(0);
    });
  });

  describe("when the organization does not have the model flag", () => {
    /** @scenario "An organization without the model flag stays on Presidio" */
    it("answers not routed, calls nothing and records nothing", async () => {
      const org = await cloudOrganization({ flagged: false });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "not_routed" });
      expect(org.modelCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });
  });

  describe("when no admin of the Cloud organization accepted the price", () => {
    /** @scenario "A Cloud organization whose admin did not accept the price stays on Presidio" */
    it("answers not routed and records nothing", async () => {
      const org = await cloudOrganization({ accepted: false });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "not_routed" });
      expect(org.modelCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });
  });

  describe("when the model fails the call", () => {
    /** @scenario "A model failure falls back to Presidio and is not billed" */
    it("answers not routed and records nothing", async () => {
      const org = await cloudOrganization({ failures: ["refused"] });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "not_routed" });
      expect(org.modelCalls()).toHaveLength(1);
      expect(await org.priced()).toEqual([]);
    });

    it("stops calling the model for a while after it timed out", async () => {
      const org = await cloudOrganization({ failures: ["aborted"] });

      await org.app.evaluatePiiOnModel(CHECK);
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(next).toEqual({ kind: "not_routed" });
      expect(org.modelCalls()).toHaveLength(1);
    });

    it("keeps calling the model after the caller itself cancelled a check", async () => {
      const org = await cloudOrganization({ failures: ["aborted"] });
      const cancelled = new AbortController();
      cancelled.abort();

      const first = await org.app.evaluatePiiOnModel({ ...CHECK, signal: cancelled.signal });
      const next = await org.app.evaluatePiiOnModel(CHECK);

      expect(first).toEqual({ kind: "not_routed" });
      expect(next.kind).toBe("answered");
      expect(org.modelCalls()).toHaveLength(2);
    });

    it("answers not routed when the model sends no list of findings", async () => {
      const org = await cloudOrganization({
        answers: [
          {
            kind: "detected",
            results: [{ status: "processed", raw_response: { anonymized: "x" } }],
          },
        ],
      });

      const answer = await org.app.evaluatePiiOnModel(CHECK);

      expect(answer).toEqual({ kind: "not_routed" });
      expect(await org.priced()).toEqual([]);
    });
  });

  describe("when the text is over the model's one-call cap", () => {
    /** @scenario "A text over the model's one-call cap stays on Presidio" */
    it("answers not routed without calling the model", async () => {
      const org = await cloudOrganization();

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text: "a".repeat(8_001) });

      expect(answer).toEqual({ kind: "not_routed" });
      expect(org.modelCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });
  });
});
