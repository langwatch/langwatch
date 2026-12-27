/**
 * @vitest-environment node
 * Strict paid from prepaid credits (ADR-250) through the whole module: a span or a /v1/pii call
 * in, billing's payer read, the model or the basic check, and the priced facts stored.
 * Spec: modules/data-privacy/specs/strict-from-credits.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  type PiiRedactionSpendPricedEventData,
  piiRedactionSpendPricedEventDataSchema,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  type BillingApi,
  type CreditPayer,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPiiRedactionModelChannel } from "../../channels/memory/memory.pii-redaction-model.channel.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;
const SPAN_TEXT = "Maria Lopez from Rotterdam asked about her order on Tuesday.";

function spanWith({ spanId }: { spanId: string }): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId,
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: SPAN_TEXT } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** An analyser answering every one-text batch with `redacted` and the model's findings. */
function analyserAnswering({ redacted }: { redacted: string }) {
  const channel = MemoryPiiRedactionModelChannel.create({ endpoint: "http://analyser:8080" });
  for (let call = 0; call < 4; call++) {
    channel.answerWith({
      kind: "detected",
      results: [{ status: "processed", raw_response: { anonymized: redacted, results: [] } }],
    });
  }
  const batches = () => channel.batches.filter((batch) => batch.texts.length > 0);
  return { channel, batches };
}

/**
 * One Cloud organization on the model flag and Strict, its admin's acceptance kept, billing
 * answering `payer`, and its spend stored. No plan is ever read: the fixture names none.
 */
async function creditsCustomer({
  released = true,
  payer = "none",
  accepted = true,
  free = false,
  balanceUnread = false,
}: {
  released?: boolean;
  payer?: CreditPayer;
  accepted?: boolean;
  free?: boolean;
  balanceUnread?: boolean;
} = {}) {
  const model = analyserAnswering({ redacted: "<redacted by the model>" });
  const presidio = analyserAnswering({ redacted: "<redacted by Presidio>" });
  const flags = new Set([
    PII_REDACTION_MODEL_FLAG,
    ...(free ? [PII_REDACTION_MODEL_FREE_FLAG] : []),
    ...(released ? [STRICT_CREDITS_FLAG] : []),
  ]);
  const acceptance = { accepted };
  const acceptances: { organizationId: string; userId: string }[] = [];
  const payerReads: string[] = [];
  const ranOutNotices: string[] = [];
  const app = await createDataPrivacyTestApp({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) => flags.has(key),
      }),
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
      }),
      entitlements: createApiFixture<EntitlementApi>(),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => acceptance.accepted,
        recordPiiRedactionModelAcceptance: async (input) => {
          acceptances.push(input);
          acceptance.accepted = true;
        },
      }),
      billing: createApiFixture<BillingApi>({
        noticeCreditsRanOut: async ({ organizationId }) => {
          ranOutNotices.push(organizationId);
        },
        getCreditPayer: async ({ organizationId }) => {
          payerReads.push(organizationId);
          if (balanceUnread) return { payer, balanceNanoUsd: null };
          return { payer, balanceNanoUsd: payer === "credits" ? 5_000_000_000 : 0 };
        },
      }),
    },
    settings: {
      isSaas: true,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
      modelDataResidency: "any" as const,
    },
    channels: async () => ({
      presidio: presidio.channel,
      piiRedactionModel: model.channel,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  app.connectSpendCommands(eventing.register(app.spendPipeline()).commands);
  await app.setForScope({
    organizationId: ORGANIZATION_ID,
    scope: { scopeType: "PROJECT", scopeId: PROJECT_ID },
    personalOnly: false,
    config: { pii: { level: "strict" } },
  });

  const send = async (span: OtlpSpan) => {
    await app.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: PROJECT_ID,
    });
    return span.attributes[0]?.value.stringValue;
  };
  const priced = async (): Promise<PiiRedactionSpendPricedEventData[]> => {
    const events = await eventStore.getEvents({
      aggregateId: ORGANIZATION_ID,
      context: { tenantId: createTenantId(ORGANIZATION_ID) },
      aggregateType: PII_REDACTION_SPEND_AGGREGATE_TYPE,
    });
    return events.map((event) => piiRedactionSpendPricedEventDataSchema.parse(event.data));
  };
  const detect = (requestKey: string, { paidOnly }: { paidOnly?: boolean } = {}) =>
    app.detectPii({
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestKey,
      text: SPAN_TEXT,
      ...(paidOnly ? { paidOnly } : {}),
    });
  return { app, send, detect, priced, model, presidio, acceptances, payerReads, ranOutNotices };
}

describe("given release_strict_credits on for an organization that accepted Strict's price", () => {
  /** @scenario "A Strict check is routed by its payer" */
  it.each(["credits", "monthly_bill"] as const)(
    "redacts a span on the model and prices it when the payer is %s",
    async (payer) => {
      const customer = await creditsCustomer({ payer });

      const redacted = await customer.send(spanWith({ spanId: "span-1" }));

      expect(redacted).toBe("<redacted by the model>");
      expect(customer.presidio.batches()).toEqual([]);
      expect(await customer.priced()).toEqual([
        expect.objectContaining({
          characters: SPAN_TEXT.length,
          priceNanoUsd: SPAN_TEXT.length * 500,
        }),
      ]);
    },
  );

  /** @scenario "A Strict check is routed by its payer" */
  it.each(["none", "unknown"] as const)(
    "redacts a span through the basic check and prices nothing when the payer is %s",
    async (payer) => {
      const customer = await creditsCustomer({ payer });

      const redacted = await customer.send(spanWith({ spanId: "span-1" }));

      expect(redacted).toBe("[PERSON] from [LOCATION] asked about her order on Tuesday.");
      expect(customer.presidio.batches()).toEqual([]);
      expect(customer.model.batches()).toEqual([]);
      expect(await customer.priced()).toEqual([]);
    },
  );

  /** @scenario "A /v1/pii Strict call is routed by its payer" */
  it.each(["credits", "monthly_bill"] as const)(
    "answers a /v1/pii call on the model and charges it when the payer is %s",
    async (payer) => {
      const customer = await creditsCustomer({ payer });

      const detection = await customer.detect("detect-1");

      expect(detection.usage.costUsd).toBeGreaterThan(0);
      expect(customer.model.batches()).toHaveLength(1);
      expect(await customer.priced()).toEqual([
        expect.objectContaining({ priceNanoUsd: SPAN_TEXT.length * 500 }),
      ]);
    },
  );

  /** @scenario "A /v1/pii Strict call is routed by its payer" */
  it.each([
    { payer: "none", code: "pii_credits_required", httpStatus: 402 },
    { payer: "unknown", code: "hosted_service_unavailable", httpStatus: 503 },
  ] as const)(
    "refuses a /v1/pii call with $code before the model runs, charging nothing, when the payer is $payer",
    async ({ payer, code, httpStatus }) => {
      const customer = await creditsCustomer({ payer });

      await expect(customer.detect("detect-1")).rejects.toMatchObject({ code, httpStatus });
      expect(customer.model.batches()).toEqual([]);
      expect(await customer.priced()).toEqual([]);
    },
  );

  describe("when billing could not read the balance of a usage-billed organization", () => {
    /** @scenario "A /v1/pii call is refused when billing could not read the balance" */
    it("refuses a /v1/pii call with a retry before the model runs, charging nothing", async () => {
      const customer = await creditsCustomer({ payer: "monthly_bill", balanceUnread: true });

      await expect(customer.detect("detect-1")).rejects.toMatchObject({
        code: "hosted_service_unavailable",
        httpStatus: 503,
      });
      expect(customer.model.batches()).toEqual([]);
      expect(await customer.priced()).toEqual([]);
    });

    /** @scenario "A /v1/pii call is refused when billing could not read the balance" */
    it("still redacts a span on the model, priced on the monthly bill", async () => {
      const customer = await creditsCustomer({ payer: "monthly_bill", balanceUnread: true });

      const redacted = await customer.send(spanWith({ spanId: "span-1" }));

      expect(redacted).toBe("<redacted by the model>");
      expect(await customer.priced()).toHaveLength(1);
    });
  });

  it("asks billing once a minute across spans and /v1/pii calls", async () => {
    const customer = await creditsCustomer({ payer: "credits" });

    await customer.send(spanWith({ spanId: "span-1" }));
    await customer.detect("detect-1");

    expect(customer.payerReads).toEqual([ORGANIZATION_ID]);
  });
});

describe("given release_strict_credits off for an organization that accepted Strict's price", () => {
  /** @scenario "With the flag off routing is unchanged" */
  it("redacts on the model, prices the span and answers /v1/pii, never asking billing", async () => {
    const customer = await creditsCustomer({ released: false, payer: "none" });

    expect(await customer.send(spanWith({ spanId: "span-1" }))).toBe("<redacted by the model>");
    await customer.detect("detect-1");

    expect(await customer.priced()).toHaveLength(2);
    expect(customer.payerReads).toEqual([]);
  });
});

describe("given an organization on the free list with no payer", () => {
  /** @scenario "The free list still wins" */
  it("redacts on the model at a price of zero and answers /v1/pii, never asking billing", async () => {
    const customer = await creditsCustomer({ free: true, payer: "none" });

    expect(await customer.send(spanWith({ spanId: "span-1" }))).toBe("<redacted by the model>");
    const detection = await customer.detect("detect-1");

    expect(detection.usage.costUsd).toBe(0);
    expect((await customer.priced()).map(({ priceNanoUsd }) => priceNanoUsd)).toEqual([0, 0]);
    expect(customer.payerReads).toEqual([]);
  });
});

describe("given a free organization with no credits", () => {
  describe("when an admin accepts Strict's price", () => {
    /** @scenario "A free organisation accepts Strict with no credits" */
    it("records the acceptance without a plan check, and keeps Strict on the basic check", async () => {
      const customer = await creditsCustomer({ accepted: false, payer: "none" });

      await customer.app.acceptPiiRedactionModel({
        organizationId: ORGANIZATION_ID,
        userId: "admin-1",
      });
      const redacted = await customer.send(spanWith({ spanId: "span-1" }));

      expect(customer.acceptances).toEqual([
        { organizationId: ORGANIZATION_ID, userId: "admin-1" },
      ]);
      expect(redacted).toBe("[PERSON] from [LOCATION] asked about her order on Tuesday.");
      expect(customer.presidio.batches()).toEqual([]);
      expect(await customer.priced()).toEqual([]);
    });
  });
});

describe("given a paid-only /v1/pii call, as the Models Playground makes", () => {
  /** @scenario "A paid-only PII call always has a payer, never the free list" */
  it("charges an organization on the free list that has credits", async () => {
    const customer = await creditsCustomer({ free: true, payer: "credits" });

    const detection = await customer.detect("detect-1", { paidOnly: true });

    expect(detection.usage.costUsd).toBe((SPAN_TEXT.length * 500) / 1e9);
    expect(await customer.priced()).toEqual([
      expect.objectContaining({ priceNanoUsd: SPAN_TEXT.length * 500 }),
    ]);
  });

  /** @scenario "A paid-only PII call always has a payer, never the free list" */
  it.each([
    { label: "the free list and nobody paying", free: true, released: true },
    { label: "credits not released for Strict and nobody paying", free: false, released: false },
  ])(
    "refuses with pii_credits_required before the model runs, given $label",
    async ({ free, released }) => {
      const customer = await creditsCustomer({ free, released, payer: "none" });

      await expect(customer.detect("detect-1", { paidOnly: true })).rejects.toMatchObject({
        code: "pii_credits_required",
        httpStatus: 402,
      });
      expect(customer.model.batches()).toEqual([]);
      expect(await customer.priced()).toEqual([]);
    },
  );
});

describe("given a paid-only call where credits are not released for Strict", () => {
  it("sends no credits ran out email, since that organisation never bought PII credits", async () => {
    const customer = await creditsCustomer({ released: false, payer: "none" });

    await expect(customer.detect("detect-1", { paidOnly: true })).rejects.toMatchObject({
      code: "pii_credits_required",
    });
    expect(customer.ranOutNotices).toEqual([]);
  });
});
