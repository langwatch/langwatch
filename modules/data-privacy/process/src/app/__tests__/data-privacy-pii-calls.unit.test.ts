/**
 * @vitest-environment node
 * The gateway's public PII calls through the module: refused until the price is accepted, then
 * answered by PII Redaction 1 and priced per character.
 * Spec: specs/ai-gateway/pii-endpoints.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPiiRedactionModelChannel } from "../../channels/memory/memory.pii-redaction-model.channel.ts";
import { PII_REDACTION_MODEL_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;

type Finding = { entity_type: string; start: number; end: number; score: number };

/** Where `value` sits in `text`, as the model reports a finding of `type`. */
function findingOf({ text, value, type }: { text: string; value: string; type: string }): Finding {
  const start = text.indexOf(value);
  return { entity_type: type, start, end: start + value.length, score: 0.9 };
}

/** One Cloud organization calling the PII endpoints, the model answering `answer` once. */
async function piiCaller({
  accepted = true,
  modelOn = true,
  answer,
  failure,
  thrown,
  isSpendConnected = true,
}: {
  accepted?: boolean;
  modelOn?: boolean;
  answer: { anonymized?: string; results?: unknown[] | null };
  failure?: string;
  thrown?: Error;
  isSpendConnected?: boolean;
}) {
  const model = MemoryPiiRedactionModelChannel.create({ endpoint: "http://pii-redaction-model:8080" });
  if (thrown) model.failWith(thrown);
  else
    model.answerWith({
      kind: "detected",
      results: [
        failure
          ? { status: "error", error_type: "EVALUATOR_ERROR", details: failure, traceback: [] }
          : { status: "processed", raw_response: answer },
      ],
    });
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => modelOn && key === PII_REDACTION_MODEL_FLAG,
      }),
      permissions: createApiFixture<AuthzApi>(),
      entitlements: createApiFixture<EntitlementApi>(),
      organizations: createApiFixture<OrganizationApi>({
        getPiiPriceAcceptances: async () => ({
          organizationAcceptedAt: null,
          checksAcceptedAt: null,
        }),
        isPiiRedactionModelAccepted: async () => accepted,
      }),
    },
    settings: { isSaas: true, piiRedactionModelEndpoint: "http://pii-redaction-model:8080" },
    channels: async () => ({
      presidio: MemoryPiiRedactionModelChannel.create({ endpoint: "http://analyser:8080" }),
      piiRedactionModel: model,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  if (isSpendConnected) app.connectSpendCommands(eventing.register(app.spendPipeline()).commands);
  const priced = async (): Promise<PiiRedactionSpendPricedEventData[]> => {
    const events = await eventStore.getEvents({
      aggregateId: ORGANIZATION_ID,
      context: { tenantId: createTenantId(ORGANIZATION_ID) },
      aggregateType: PII_REDACTION_SPEND_AGGREGATE_TYPE,
    });
    return events.map((event) => piiRedactionSpendPricedEventDataSchema.parse(event.data));
  };
  const modelCalls = () => model.batches.filter((batch) => batch.texts.length > 0);
  return { app, priced, modelCalls };
}

const caller = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };

describe("given a public PII detect call", () => {
  /** @scenario "Detect returns each piece of personal data with its type and place" */
  it("lists each entity with its type, start and end in the caller's text", async () => {
    const text = "Maria Lopez, maria@example.com, +31 6 1234 5678";
    const findings = [
      findingOf({ text, value: "Maria Lopez", type: "PERSON" }),
      findingOf({ text, value: "maria@example.com", type: "EMAIL_ADDRESS" }),
      findingOf({ text, value: "+31 6 1234 5678", type: "PHONE_NUMBER" }),
    ];
    const { app } = await piiCaller({
      answer: { anonymized: "<PERSON>, <EMAIL_ADDRESS>, <PHONE_NUMBER>", results: findings },
    });

    const detection = await app.detectPii({ ...caller, requestKey: "detect-1", text });

    expect(detection.entities.map(({ type, start, end }) => ({ type, start, end }))).toEqual(
      findings.map(({ entity_type, start, end }) => ({ type: entity_type, start, end })),
    );
  });

  describe("when no organization admin accepted the PII Redaction 1 price", () => {
    /** @scenario "A PII call is refused until the price is accepted" */
    it("refuses with pii_price_not_accepted and charges nothing", async () => {
      const text = "Maria Lopez asked about her order.";
      const { app, priced, modelCalls } = await piiCaller({
        accepted: false,
        answer: { anonymized: "<PERSON> asked about her order.", results: [] },
      });

      await expect(
        app.detectPii({ ...caller, requestKey: "detect-refused", text }),
      ).rejects.toMatchObject({ code: "pii_price_not_accepted" });
      expect(modelCalls()).toEqual([]);
      expect(await priced()).toEqual([]);
    });
  });

  describe.each([
    { case: "no list of findings", results: undefined },
    { case: "a null list of findings", results: null },
  ])("when the model answers with $case", ({ results }) => {
    /** @scenario "A detect call the model could not answer is not charged" */
    it("refuses with hosted_service_unavailable, charges nothing and counts an error", async () => {
      const text = "Maria Lopez asked about her order.";
      const { app, priced, modelCalls } = await piiCaller({
        answer: { anonymized: "<PERSON> asked about her order.", results },
      });

      await expect(
        app.detectPii({ ...caller, requestKey: "detect-unanswered", text }),
      ).rejects.toMatchObject({ code: "hosted_service_unavailable", httpStatus: 503 });
      expect(modelCalls()).toHaveLength(1);
      const usage = await app.findPiiRedactionUsage({ since: 0, until: Date.now() + 1 });
      expect(usage).toMatchObject([{ use: "gateway", outcome: "error", batches: 1 }]);
      expect(await priced()).toEqual([]);
    });
  });
});

describe("given a public PII redact call", () => {
  /** @scenario "Redact returns the text with personal data masked by type" */
  it("masks the name and the email by type and keeps the rest of the text", async () => {
    const text = "Hi, I'm Maria Lopez, write to maria@example.com about the order.";
    const { app } = await piiCaller({
      answer: {
        anonymized: "Hi, I'm <PERSON>, write to <EMAIL_ADDRESS> about the order.",
        results: [
          findingOf({ text, value: "Maria Lopez", type: "PERSON" }),
          findingOf({ text, value: "maria@example.com", type: "EMAIL_ADDRESS" }),
        ],
      },
    });

    const redaction = await app.redactPii({ ...caller, requestKey: "redact-1", text });

    expect(redaction.text).toBe("Hi, I'm <PERSON>, write to <EMAIL_ADDRESS> about the order.");
  });

  /** @scenario "A PII call is charged per character" */
  it("records one priced fact at 2,000 characters times the price per character", async () => {
    const sentence = "Maria Lopez from Rotterdam asked about her order on Tuesday. ";
    const text = sentence.repeat(Math.ceil(2_000 / sentence.length)).slice(0, 2_000);
    const { app, priced } = await piiCaller({ answer: { anonymized: text, results: [] } });

    await app.redactPii({ ...caller, requestKey: "redact-2000", text });

    expect(await priced()).toEqual([
      expect.objectContaining({ characters: 2_000, priceNanoUsd: 2_000 * 500 }),
    ]);
  });

  describe("when its priced fact cannot be recorded", () => {
    /** @scenario "A PII call whose charge cannot be recorded answers no cost" */
    it("returns the redaction and answers a cost of zero", async () => {
      const text = "Maria Lopez asked about her order.";
      const { app, priced } = await piiCaller({
        answer: { anonymized: "<PERSON> asked about her order.", results: [] },
        isSpendConnected: false,
      });

      const redaction = await app.redactPii({ ...caller, requestKey: "redact-unbilled", text });

      expect(redaction.text).toBe("<PERSON> asked about her order.");
      expect(redaction.usage.costUsd).toBe(0);
      expect(await priced()).toEqual([]);
    });
  });

  describe("when the model answers without a redacted text", () => {
    /** @scenario "A redact call the model could not answer is not charged" */
    it("refuses with hosted_service_unavailable and charges nothing", async () => {
      const text = "Maria Lopez asked about her order.";
      const { app, priced, modelCalls } = await piiCaller({ answer: { results: [] } });

      await expect(
        app.redactPii({ ...caller, requestKey: "redact-unanswered", text }),
      ).rejects.toMatchObject({ code: "hosted_service_unavailable", httpStatus: 503 });
      expect(modelCalls()).toHaveLength(1);
      expect(await priced()).toEqual([]);
    });
  });
});

describe("given a public PII call while the PII model is off for the organization", () => {
  /** @scenario "A PII call is refused while the PII model is off for the organization" */
  it("refuses with hosted_service_unavailable, never calls the model and charges nothing", async () => {
    const { app, priced, modelCalls } = await piiCaller({
      modelOn: false,
      answer: { results: [] },
    });

    await expect(
      app.detectPii({ ...caller, requestKey: "detect-off", text: "Maria Lopez" }),
    ).rejects.toMatchObject({ code: "hosted_service_unavailable", httpStatus: 503 });
    expect(modelCalls()).toHaveLength(0);
    expect(await priced()).toEqual([]);
  });
});

describe("given a public PII redact call the model fails on", () => {
  /** @scenario "A PII call the model failed on is not charged" */
  it("refuses with hosted_service_unavailable, never echoes the failure, and charges nothing", async () => {
    const text = "Maria Lopez asked about her order.";
    const { app, priced } = await piiCaller({
      answer: {},
      failure: "the model timed out reading: Maria Lopez asked",
    });

    const refused = app.redactPii({ ...caller, requestKey: "redact-failed", text });

    await expect(refused).rejects.toMatchObject({
      code: "hosted_service_unavailable",
      httpStatus: 503,
    });
    await expect(refused).rejects.not.toMatchObject({ message: expect.stringContaining("Maria") });
    expect(await priced()).toEqual([]);
  });
});

describe("given a public PII detect call the model answers unreadable findings for", () => {
  // supports: "A detect call the model could not answer is not charged"
  it.each([
    ["a fractional offset", [{ entity_type: "PERSON", start: 0.5, end: 4, score: 0.9 }]],
    ["an empty entity type", [{ entity_type: "", start: 0, end: 4, score: 0.9 }]],
    ["a negative offset", [{ entity_type: "PERSON", start: -1, end: 4, score: 0.9 }]],
    ["a range past the text", [{ entity_type: "PERSON", start: 0, end: 500, score: 0.9 }]],
    ["a range ending before it starts", [{ entity_type: "PERSON", start: 6, end: 2, score: 0.9 }]],
  ])("refuses %s with hosted_service_unavailable and charges nothing", async (_, results) => {
    const text = "Maria Lopez asked about her order.";
    const { app, priced } = await piiCaller({ answer: { anonymized: "x", results } });

    await expect(
      app.detectPii({ ...caller, requestKey: "detect-unreadable", text }),
    ).rejects.toMatchObject({ code: "hosted_service_unavailable", httpStatus: 503 });
    expect(await priced()).toEqual([]);
  });
});

describe("given a public PII redact call whose model call times out", () => {
  // supports: "A PII call the model failed on is not charged"
  it("refuses with hosted_service_unavailable and charges nothing", async () => {
    const text = "Maria Lopez asked about her order.";
    const timedOut = new DOMException("the model took too long", "TimeoutError");
    const { app, priced } = await piiCaller({ answer: {}, thrown: timedOut });

    await expect(
      app.redactPii({ ...caller, requestKey: "redact-timeout", text }),
    ).rejects.toMatchObject({ code: "hosted_service_unavailable", httpStatus: 503 });
    expect(await priced()).toEqual([]);
  });
});

describe("given a public PII redact call that fails for a reason not the model's", () => {
  // supports: "A PII call the model failed on is not charged"
  it("lets the original failure through unchanged and charges nothing", async () => {
    const outage = new Error("connection pool exhausted");
    const { app, priced } = await piiCaller({ answer: {}, thrown: outage });

    await expect(
      app.redactPii({ ...caller, requestKey: "redact-outage", text: "Maria Lopez" }),
    ).rejects.toBe(outage);
    expect(await priced()).toEqual([]);
  });
});
