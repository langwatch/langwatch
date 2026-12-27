/**
 * @vitest-environment node
 * A trace's spans reach the PII redaction model together: one call per 8,000 characters of the
 * batch, not one per span, while each span is still priced alone under its own request id.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPiiRedactionModelChannel } from "../../channels/memory/memory.pii-redaction-model.channel.ts";
import type { PiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import { PII_REDACTION_MODEL_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { fakePiiModel } from "../../services/__tests__/pii-redaction-split.fixture.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;

function spanWith({ spanId, input }: { spanId: string; input: string }): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId,
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: input } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** A model that masks "Maria" in every text it is sent, and records each call. */
function maskingModel(): PiiRedactionModelChannel & { calls: PiiDetectionRequest[] } {
  const calls: PiiDetectionRequest[] = [];
  return {
    calls,
    detect: async (input) => {
      if (input.texts.length === 0) return { kind: "detected", results: [] };
      calls.push(input);
      return {
        kind: "detected",
        results: input.texts.map((text) => ({
          status: "processed" as const,
          raw_response: { anonymized: text.replaceAll("Maria", "<PERSON>") },
        })),
      };
    },
  };
}

const permissions = createApiFixture<AuthzApi>({
  checkScopeLineage: async () => ({ kind: "consistent" }),
});
const entitlements = createApiFixture<EntitlementApi>();

/** The planted-findings model, so a packed text's answer can be cut back to each value. */
function findingModel(): PiiRedactionModelChannel & { calls: { texts: string[] }[] } {
  const fake = fakePiiModel({ planted: [{ value: "Maria", entity: "PERSON", score: 0.9 }] });
  return {
    detect: (input) => fake.channel.detect(input),
    get calls() {
      return fake.calls.map((texts) => ({ texts }));
    },
  };
}

async function strictOrganizationOnTheModel({ fields }: { fields?: string[] } = {}) {
  const model = fields ? findingModel() : maskingModel();
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => key === PII_REDACTION_MODEL_FLAG,
      }),
      permissions,
      entitlements,
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => true,
      }),
    },
    settings: {
      isSaas: true,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
      modelDataResidency: "any" as const,
    },
    channels: async () => ({
      presidio: MemoryPiiRedactionModelChannel.create({ endpoint: "http://langevals:5562" }),
      piiRedactionModel: model,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  app.connectSpendCommands(eventing.register(app.spendPipeline()).commands);
  await app.setPiiRedactionLevel({ projectId: PROJECT_ID, level: "STRICT" });
  if (fields) {
    await app.setForScope({
      organizationId: ORGANIZATION_ID,
      scope: { scopeType: "PROJECT", scopeId: PROJECT_ID },
      personalOnly: false,
      config: { pii: { level: "strict", fields } },
    });
  }
  const priced = async () => {
    const events = await eventStore.getEvents({
      aggregateId: ORGANIZATION_ID,
      context: { tenantId: createTenantId(ORGANIZATION_ID) },
      aggregateType: PII_REDACTION_SPEND_AGGREGATE_TYPE,
    });
    return events.map((event) => piiRedactionSpendPricedEventDataSchema.parse(event.data));
  };
  return { app, model, priced };
}

/** Five short spans of one trace, shaped like a field-rule customer's tool and model spans. */
function fiveShortSpans(): OtlpSpan[] {
  return [0, 1, 2, 3, 4].map((n) =>
    spanWith({ spanId: `span-${n}`, input: `{"first_name":"Maria","turn":${n}}` }),
  );
}

describe("given a Strict organization routed to the PII redaction model", () => {
  describe("when a coalesced batch of five short spans of one trace is redacted", () => {
    /** @scenario "A trace's spans share one PII model call" */
    it("sends them to the model in one call and redacts every span", async () => {
      const { app, model } = await strictOrganizationOnTheModel();
      const spans = fiveShortSpans();

      await app.redactSpans({
        spans: spans.map((span) => ({ span, resource: null, piiRedactionLevel: "STRICT" })),
        tenantId: PROJECT_ID,
      });

      expect(model.calls).toHaveLength(1);
      expect(model.calls[0]?.texts).toHaveLength(5);
      expect(spans.map((span) => span.attributes[0]?.value.stringValue)).toEqual(
        [0, 1, 2, 3, 4].map((n) => `{"first_name":"[PERSON]","turn":${n}}`),
      );
    });

    /** @scenario "A trace's spans share one PII model call" */
    it("prices each span alone, as when it was sent by itself", async () => {
      const together = await strictOrganizationOnTheModel();
      const alone = await strictOrganizationOnTheModel();

      await together.app.redactSpans({
        spans: fiveShortSpans().map((span) => ({
          span,
          resource: null,
          piiRedactionLevel: "STRICT",
        })),
        tenantId: PROJECT_ID,
      });
      for (const span of fiveShortSpans()) {
        await alone.app.redactSpan({
          span,
          resource: null,
          piiRedactionLevel: "STRICT",
          tenantId: PROJECT_ID,
        });
      }

      const factsOf = async (customer: typeof together) =>
        (await customer.priced()).map(({ requestId, characters, texts, priceNanoUsd }) => ({
          requestId,
          characters,
          texts,
          priceNanoUsd,
        }));
      expect(alone.model.calls).toHaveLength(5);
      expect(await factsOf(together)).toEqual(await factsOf(alone));
    });
  });

  describe("when the trace's spans hold more than one model call's 8,000 characters", () => {
    /** @scenario "A trace's spans share one PII model call" */
    it("starts a new call before the batch would pass 8,000 characters, never cutting a span", async () => {
      const { app, model } = await strictOrganizationOnTheModel();
      const spans = [0, 1, 2, 3, 4].map((n) =>
        spanWith({ spanId: `span-${n}`, input: `Maria ${"x".repeat(2_994)}` }),
      );

      await app.redactSpans({
        spans: spans.map((span) => ({ span, resource: null, piiRedactionLevel: "STRICT" })),
        tenantId: PROJECT_ID,
      });

      expect(model.calls.map((call) => call.texts.length)).toEqual([2, 2, 1]);
      expect(
        spans.every((span) => span.attributes[0]?.value.stringValue?.startsWith("[PERSON]")),
      ).toBe(true);
    });
  });
});

describe("given a Strict organization routed to the PII redaction model", () => {
  describe("when a batch delivers the same span twice", () => {
    /** @scenario "A trace's spans share one PII model call" */
    it("prices each delivery as that span alone, under one request id", async () => {
      const { app, priced } = await strictOrganizationOnTheModel();
      const input = `{"first_name":"Maria"}`;
      const spans = [
        spanWith({ spanId: "span-0", input }),
        spanWith({ spanId: "span-1", input }),
        spanWith({ spanId: "span-0", input }),
      ];

      await app.redactSpans({
        spans: spans.map((span) => ({ span, resource: null, piiRedactionLevel: "STRICT" })),
        tenantId: PROJECT_ID,
      });

      const facts = await priced();
      expect(new Set(facts.map((fact) => fact.requestId)).size).toBe(2);
      expect(facts.every((fact) => fact.characters === input.length)).toBe(true);
      expect(
        spans.every((span) => span.attributes[0]?.value.stringValue?.includes("[PERSON]")),
      ).toBe(true);
    });
  });
});

describe("given a Strict organization with a field rule, routed to the PII redaction model", () => {
  /** Spans whose listed values are all new, so none is held from an earlier answer. */
  const listedSpans = () =>
    [0, 1, 2].map((n) =>
      spanWith({ spanId: `span-${n}`, input: `{"first_name":"Maria ${n}","note":"order ${n}"}` }),
    );

  describe("when a coalesced batch packs its spans' listed values into one model text", () => {
    /** @scenario "A trace's spans share one PII model call" */
    it("bills each span what it is billed alone", async () => {
      const together = await strictOrganizationOnTheModel({ fields: ["first_name", "note"] });
      const alone = await strictOrganizationOnTheModel({ fields: ["first_name", "note"] });

      await together.app.redactSpans({
        spans: listedSpans().map((span) => ({ span, resource: null, piiRedactionLevel: "STRICT" })),
        tenantId: PROJECT_ID,
      });
      for (const span of listedSpans()) {
        await alone.app.redactSpan({
          span,
          resource: null,
          piiRedactionLevel: "STRICT",
          tenantId: PROJECT_ID,
        });
      }

      const factsOf = async (customer: typeof together) =>
        (await customer.priced()).map(({ requestId, characters, texts, priceNanoUsd }) => ({
          requestId,
          characters,
          texts,
          priceNanoUsd,
        }));
      expect(together.model.calls.map((call) => call.texts.length)).toEqual([1]);
      expect(await factsOf(together)).toEqual(await factsOf(alone));
    });
  });
});
