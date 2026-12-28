/**
 * @vitest-environment node
 * A free organisation's first $1.00 of Strict, through the whole module: billing's usage-billed
 * fact and the priced spend folded, then a span or a gateway call routed by them.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PII_REDACTION_SPEND_MODEL,
  PII_REDACTION_RATE_VERSION,
  type PiiRedactionSpendPricedEventData,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  USAGE_BILLING_CHANGED_EVENT_TYPE,
  usageBillingChangedEventDataSchema,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import { MemoryPiiRedactionSpendTotalRepository } from "../../repositories/memory/memory.pii-redaction-spend-total.repository.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_STRICT_FREE_ALLOWANCE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;
const CENT = 10_000_000;
const T0 = Date.UTC(2026, 11, 14, 9);

/** Billing's pipeline as its contract names the usage-billed fact data-privacy folds. */
function billingStandIn(eventing: EventSourcing) {
  const owner = eventing.register(
    definePipeline({
      name: "data_privacy_billing_stand_in",
      aggregate: defineAggregate({ type: "organization" }),
    })
      .withEvents([
        z.object({
          ...EventSchema.shape,
          type: z.literal(USAGE_BILLING_CHANGED_EVENT_TYPE),
          data: usageBillingChangedEventDataSchema,
        }),
      ])
      .build(),
  );
  let next = 0;
  return async ({ usageBilled, occurredAt }: { usageBilled: boolean; occurredAt: number }) => {
    next += 1;
    const data = {
      tenantId: ORGANIZATION_ID,
      occurredAt,
      organizationId: ORGANIZATION_ID,
      usageBilled,
      fromCatchUp: false,
    };
    await owner.service.storeEvents(
      [
        {
          id: `usage-billing-${next}`,
          aggregateId: ORGANIZATION_ID,
          aggregateType: "organization",
          tenantId: createTenantId(ORGANIZATION_ID),
          version: "2026-09-30",
          createdAt: occurredAt,
          occurredAt,
          type: USAGE_BILLING_CHANGED_EVENT_TYPE,
          data,
        },
      ],
      { tenantId: createTenantId(ORGANIZATION_ID) },
    );
  };
}

function spanWith(input: string): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: `span-${input.length}`,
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

/** An analyser answering every call with `redacted`. */
function analyserAnswering({ redacted, calls }: { redacted: string; calls: number }) {
  const channel = MemoryPresidioChannel.create({ endpoint: "http://analyser:8080" });
  for (let call = 0; call < calls; call++) {
    channel.answerWith({
      kind: "detected",
      results: [{ status: "processed", raw_response: { anonymized: redacted, results: [] } }],
    });
  }
  const batches = () => channel.batches.filter((batch) => batch.texts.length > 0);
  return { channel, batches };
}

const SPAN_TEXT = "Maria Lopez from Rotterdam asked about her order on Tuesday.";
/** What the rule-based check in the process leaves of SPAN_TEXT. */
const CHECKED_BY_RULES = "[PERSON] from [LOCATION] asked about her order on Tuesday.";

/**
 * One Cloud organisation with the model flag on and Strict accepted, its usage billing as
 * `usageBilled` says (undefined: never folded) and `spentNanoUsd` of priced spend recorded.
 */
async function cloudOrganisation({
  allowanceFlag = true,
  freeListed = false,
  usageBilled,
  spentNanoUsd = 0,
  spendTotals = MemoryPiiRedactionSpendTotalRepository.create(),
}: {
  allowanceFlag?: boolean;
  freeListed?: boolean;
  usageBilled?: boolean;
  spentNanoUsd?: number;
  spendTotals?: MemoryPiiRedactionSpendTotalRepository;
}) {
  const model = analyserAnswering({ redacted: "<redacted by the model>", calls: 4 });
  const presidio = analyserAnswering({ redacted: "<redacted by Presidio>", calls: 4 });
  const flags = new Set([
    PII_REDACTION_MODEL_FLAG,
    ...(allowanceFlag ? [PII_STRICT_FREE_ALLOWANCE_FLAG] : []),
  ]);
  const app = await createDataPrivacyTestApp({
    repositories: { spendTotals },
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async (key) => flags.has(key) }),
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
      }),
      entitlements: createApiFixture<EntitlementApi>(),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => true,
      }),
    },
    settings: {
      isSaas: true,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
    },
    channels: async () => ({
      presidio: presidio.channel,
      piiRedactionModel: model.channel,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const recordUsageBilling = billingStandIn(eventing);
  eventing.register(app.factsPipeline());
  const spend = eventing.register(app.spendPipeline());
  app.connectSpendCommands(spend.commands);

  if (usageBilled !== undefined) await recordUsageBilling({ usageBilled, occurredAt: T0 });
  if (spentNanoUsd > 0) {
    const fact: PiiRedactionSpendPricedEventData = {
      tenantId: ORGANIZATION_ID,
      occurredAt: T0,
      organizationId: ORGANIZATION_ID,
      projectId: PROJECT_ID,
      requestId: "earlier-spend",
      model: PII_REDACTION_SPEND_MODEL,
      rateVersion: PII_REDACTION_RATE_VERSION,
      characters: spentNanoUsd / 500,
      texts: 1,
      priceNanoUsd: spentNanoUsd,
      costNanoUsd: 0,
    };
    await spend.commands.recordSpendPriced.send(fact);
  }
  // Setting the rule reads who pays and keeps the answer for a minute, so set it in the past.
  const clock = freeListed
    ? vi
        .spyOn(Temporal.Now, "instant")
        .mockReturnValue(Temporal.Now.instant().subtract({ seconds: 61 }))
    : undefined;
  await app.setPiiRedactionLevel({ projectId: PROJECT_ID, level: "STRICT" });
  clock?.mockRestore();
  // Listed after its rule is set: a PII change on a listed organisation asks it to pay.
  if (freeListed) flags.add(PII_REDACTION_MODEL_FREE_FLAG);

  const send = async () => {
    const span = spanWith(SPAN_TEXT);
    await app.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: PROJECT_ID,
    });
    return span.attributes[0]?.value.stringValue;
  };
  const fallbacks = async () =>
    (await app.countPiiRedactionOutcomes({ since: 0, until: Date.now() + 86_400_000 })).map(
      ({ outcome }) => outcome,
    );
  const caller = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
  const spent = async () =>
    (await spendTotals.findTotal({ organizationId: ORGANIZATION_ID })).spentNanoUsd;
  return { app, send, model, presidio, fallbacks, recordUsageBilling, caller, spent };
}

describe("given a free organisation on Cloud that accepted Strict's price", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("when billing records that the organisation is usage billed", () => {
    /** @scenario "Billing's usage-billed fact reaches data-privacy's own fold" */
    it("reads it as usage billed, so its spend past $1.00 still runs the model", async () => {
      const org = await cloudOrganisation({ usageBilled: true, spentNanoUsd: 300 * CENT });

      expect(await org.send()).toBe("<redacted by the model>");
    });
  });

  describe("when its allowance is partly used", () => {
    /** @scenario "A free organisation that accepted, with allowance left, runs the model priced" */
    it("sends the batch to the model", async () => {
      const org = await cloudOrganisation({ usageBilled: false, spentNanoUsd: 40 * CENT });

      expect(await org.send()).toBe("<redacted by the model>");
      expect(await org.spent()).toBeGreaterThan(40 * CENT);
      expect(org.presidio.batches()).toEqual([]);
    });
  });

  describe("when its priced spend reached $1.00", () => {
    /** @scenario "A free organisation that used its allowance goes back to the rule-based check" */
    it("checks the batch by rules, counted as free_allowance_used", async () => {
      const org = await cloudOrganisation({ usageBilled: false, spentNanoUsd: 100 * CENT });

      expect(await org.send()).toBe(CHECKED_BY_RULES);
      expect(org.model.batches()).toEqual([]);
      expect(await org.fallbacks()).toContain("free_allowance_used");
    });
  });

  describe("when a batch takes its spend past $1.00", () => {
    /** @scenario "The batch that crosses $1.00 runs the model and the next one in the same minute does not" */
    it("checks the next batch by rules without waiting for the routing cache", async () => {
      const now = vi.spyOn(Temporal.Now, "instant");
      now.mockReturnValue(Temporal.Instant.fromEpochMilliseconds(T0));
      const org = await cloudOrganisation({
        usageBilled: false,
        spentNanoUsd: 100 * CENT - 10_000,
      });

      expect(await org.send()).toBe("<redacted by the model>");
      expect(await org.spent()).toBeGreaterThan(100 * CENT);

      expect(await org.send()).toBe(CHECKED_BY_RULES);
      expect(await org.fallbacks()).toContain("free_allowance_used");
    });
  });

  describe("when billing never told data-privacy about it and it spent $1.00", () => {
    it("is capped as a free organisation", async () => {
      const org = await cloudOrganisation({ spentNanoUsd: 100 * CENT });

      expect(await org.send()).toBe(CHECKED_BY_RULES);
    });
  });

  describe("when it is usage billed and spent $25.00", () => {
    /** @scenario "A usage-billed organisation runs the model past $1.00" */
    it("sends the batch to the model", async () => {
      const org = await cloudOrganisation({ usageBilled: true, spentNanoUsd: 2_500 * CENT });

      expect(await org.send()).toBe("<redacted by the model>");
      expect(await org.spent()).toBeGreaterThan(2_500 * CENT);
    });
  });

  describe("when it is on the free list with no usage-billed fact", () => {
    /** @scenario "A free-listed organisation is never capped" */
    it("sends the batch to the model", async () => {
      const org = await cloudOrganisation({ freeListed: true });

      expect(await org.send()).toBe("<redacted by the model>");
      expect(await org.spent()).toBe(0);
    });
  });

  describe("when the free allowance flag is off and it spent $3.00", () => {
    /** @scenario "With the flag off a free organisation past $1.00 still runs the model" */
    it("sends the batch to the model, as today", async () => {
      const org = await cloudOrganisation({
        allowanceFlag: false,
        usageBilled: false,
        spentNanoUsd: 300 * CENT,
      });

      expect(await org.send()).toBe("<redacted by the model>");
      expect(await org.spent()).toBeGreaterThan(300 * CENT);
    });
  });

  describe("when it used its allowance and then upgrades", () => {
    /** @scenario "A free organisation that upgrades runs the model again" */
    it("runs the model once the routing cache is past", async () => {
      const now = vi.spyOn(Temporal.Now, "instant");
      now.mockReturnValue(Temporal.Instant.fromEpochMilliseconds(T0));
      const org = await cloudOrganisation({ usageBilled: false, spentNanoUsd: 100 * CENT });
      expect(await org.send()).toBe(CHECKED_BY_RULES);

      await org.recordUsageBilling({ usageBilled: true, occurredAt: T0 + 1_000 });
      expect(await org.send()).toBe(CHECKED_BY_RULES);
      now.mockReturnValue(Temporal.Instant.fromEpochMilliseconds(T0 + 61_000));

      expect(await org.send()).toBe("<redacted by the model>");
    });
  });

  describe("when its spend total cannot be read", () => {
    /** @scenario "A failed allowance read keeps the batch off the model" */
    it("checks the batch by rules, counted as routing_error", async () => {
      const spendTotals = MemoryPiiRedactionSpendTotalRepository.create();
      const org = await cloudOrganisation({ usageBilled: false, spendTotals });
      vi.spyOn(spendTotals, "findTotal").mockRejectedValue(new Error("postgres unavailable"));

      expect(await org.send()).toBe(CHECKED_BY_RULES);
      expect(org.model.batches()).toEqual([]);
      expect(await org.fallbacks()).toContain("routing_error");
    });
  });
});

describe("given a gateway PII call", () => {
  describe("when a free organisation past its allowance calls detect", () => {
    /** @scenario "A detect call from a free organisation past its allowance is refused before the model runs" */
    it("refuses with pii_free_allowance_used, HTTP 402, and calls no model", async () => {
      const org = await cloudOrganisation({ usageBilled: false, spentNanoUsd: 100 * CENT });

      await expect(
        org.app.detectPii({ ...org.caller, requestKey: "detect-capped", text: SPAN_TEXT }),
      ).rejects.toMatchObject({ code: "pii_free_allowance_used", httpStatus: 402 });
      expect(org.model.batches()).toEqual([]);
      expect(await org.spent()).toBe(100 * CENT);
    });
  });

  describe("when a free organisation with $0.001 left sends a call priced over it", () => {
    /** @scenario "A gateway call that would take a free organisation past $1.00 is refused before the model runs" */
    it("refuses the 8,000-character call and answers one that fits", async () => {
      const org = await cloudOrganisation({ usageBilled: false, spentNanoUsd: 99.9 * CENT });

      await expect(
        org.app.redactPii({ ...org.caller, requestKey: "redact-over", text: "a".repeat(8_000) }),
      ).rejects.toMatchObject({ code: "pii_free_allowance_used", httpStatus: 402 });
      expect(org.model.batches()).toEqual([]);
      expect(await org.spent()).toBe(99.9 * CENT);

      await org.app.redactPii({ ...org.caller, requestKey: "redact-fits", text: SPAN_TEXT });
      expect(org.model.batches()).toHaveLength(1);
    });
  });

  describe("when two calls that each fit what is left are in flight together", () => {
    /** @scenario "Gateway calls in flight together each pass, and the next call is refused" */
    it("answers both, as Instant Evals lets its crossing call through, then refuses", async () => {
      const spendTotals = MemoryPiiRedactionSpendTotalRepository.create();
      const org = await cloudOrganisation({
        usageBilled: false,
        spentNanoUsd: 99.5 * CENT,
        spendTotals,
      });
      // In flight together: each reads the total before the other one is folded.
      const folded = { spentNanoUsd: 99.5 * CENT };
      vi.spyOn(spendTotals, "findTotal")
        .mockResolvedValueOnce(folded)
        .mockResolvedValueOnce(folded);

      for (const [key, letter] of [
        ["together-1", "a"],
        ["together-2", "b"],
      ] as const) {
        await org.app.redactPii({ ...org.caller, requestKey: key, text: letter.repeat(8_000) });
      }
      expect(org.model.batches()).toHaveLength(2);
      expect(await org.spent()).toBe(100.3 * CENT);

      await expect(
        org.app.redactPii({ ...org.caller, requestKey: "redact-after", text: SPAN_TEXT }),
      ).rejects.toMatchObject({ code: "pii_free_allowance_used", httpStatus: 402 });
    });
  });

  describe.each([
    { who: "a usage-billed organisation", usageBilled: true, freeListed: false, flag: true },
    { who: "a free-listed organisation", usageBilled: undefined, freeListed: true, flag: true },
    { who: "a free organisation, flag off", usageBilled: false, freeListed: false, flag: false },
  ])("when $who past $1.00 calls detect", ({ usageBilled, freeListed, flag }) => {
    const priced = !freeListed;
    /** @scenario "A gateway call past $1.00 is answered when the allowance does not apply" */
    it("is answered by the model", async () => {
      const org = await cloudOrganisation({
        allowanceFlag: flag,
        freeListed,
        usageBilled,
        spentNanoUsd: 2_500 * CENT,
      });

      const detection = await org.app.detectPii({
        ...org.caller,
        requestKey: "detect-answered",
        text: SPAN_TEXT,
      });

      expect(detection.usage.characters).toBe(SPAN_TEXT.length);
      expect(org.model.batches()).toHaveLength(1);
      expect(detection.usage.costUsd > 0).toBe(priced);
      expect((await org.spent()) > 2_500 * CENT).toBe(priced);
    });
  });

  describe("when the allowance cannot be read", () => {
    /** @scenario "A gateway call whose allowance cannot be read is refused before the model runs" */
    it("fails and calls no model", async () => {
      const spendTotals = MemoryPiiRedactionSpendTotalRepository.create();
      const org = await cloudOrganisation({ usageBilled: false, spendTotals });
      const failure = new Error("postgres unavailable");
      const unreadable = vi.spyOn(spendTotals, "findTotal").mockRejectedValue(failure);

      await expect(
        org.app.redactPii({ ...org.caller, requestKey: "redact-unread", text: SPAN_TEXT }),
      ).rejects.toBe(failure);
      expect(org.model.batches()).toEqual([]);
      unreadable.mockRestore();
      expect(await org.spent()).toBe(0);
    });
  });

  describe("when a free organisation with allowance left calls redact", () => {
    /** @scenario "A redact call from a free organisation with allowance left is answered and priced" */
    it("is answered and priced", async () => {
      const org = await cloudOrganisation({ usageBilled: false, spentNanoUsd: 10 * CENT });

      const redaction = await org.app.redactPii({
        ...org.caller,
        requestKey: "redact-allowed",
        text: SPAN_TEXT,
      });

      expect(redaction.text).toBe("<redacted by the model>");
      expect(redaction.usage.costUsd).toBeGreaterThan(0);
    });
  });
});
