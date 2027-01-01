/**
 * Where a Strict batch goes once prepaid credits are released (ADR-250): billing names who pays,
 * and only credits or the monthly bill reach the model. Spec: specs/strict-from-credits.feature
 */
import {
  type BillingApi,
  type CreditPayer,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_REDACTION_MODEL_TIMEOUT_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { PiiRedactionModelRoutingService } from "../pii-redaction-model-routing.service.ts";
import { PiiRedactionPayerService } from "../pii-redaction-payer.service.ts";
import type { PiiStrictFreeAllowanceCap } from "../pii-strict-free-allowance.service.ts";
import { PresidioRedactionService } from "../presidio-redaction.service.ts";
import { everyCheckPriced, financingOverMemory } from "./pii-model-financing.fixture.ts";

const { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID } = dataPrivacyTestGraph;
const MINUTE_MS = 60_000;

const metrics = {
  analysisCalled: () => void 0,
  analysisObserved: () => void 0,
  analysisFinished: () => void 0,
};

/** A Cloud organization on the model flag, with billing answering `payer` when asked. */
function setup({
  released = true,
  payer = "credits",
  payerFails = false,
  accepted = true,
  free = false,
  cap = "uncapped",
}: {
  /** release_strict_credits is on for the organization. */
  released?: boolean;
  payer?: CreditPayer;
  payerFails?: boolean;
  accepted?: boolean;
  free?: boolean;
  /** The free allowance's answer (ADR 002); uncapped leaves it out of the way. */
  cap?: PiiStrictFreeAllowanceCap;
} = {}) {
  const clock = { now: 1_000_000 };
  const billingAnswer = { payer, fails: payerFails };
  const payerReads: string[] = [];
  const ranOutNotices: string[] = [];
  const billing = createApiFixture<BillingApi>({
    getCreditPayer: async ({ organizationId }) => {
      payerReads.push(organizationId);
      if (billingAnswer.fails) throw new Error("billing unreachable");
      return { payer: billingAnswer.payer, balanceNanoUsd: null };
    },
    noticeCreditsRanOut: async ({ organizationId }) => {
      ranOutNotices.push(organizationId);
    },
  });
  const flagReads: string[] = [];
  const capReads: string[] = [];
  const featureFlags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (key) => {
      flagReads.push(key);
      if (key === PII_REDACTION_MODEL_FLAG) return true;
      if (key === PII_REDACTION_MODEL_FREE_FLAG) return free;
      if (key === STRICT_CREDITS_FLAG) return released;
      return false;
    },
  });
  const planReads: string[] = [];
  const entitlements = createApiFixture<EntitlementApi>({
    getActivePlan: async ({ organizationId }) => {
      planReads.push(organizationId);
      return { planSource: "subscription", type: "GROWTH", name: "Growth", free: false } as never;
    },
  });
  const now = () => clock.now;
  const routing = PiiRedactionModelRoutingService.create({
    model: PresidioRedactionService.create({
      presidio: MemoryPresidioChannel.create({ endpoint: "http://pii-redaction-model:8080" }),
      metrics,
      timeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
      method: "pii_redaction_model",
    }),
    featureFlags,
    organizations: createApiFixture<OrganizationApi>({
      isPiiRedactionModelAccepted: async () => accepted,
    }),
    scopes: DataPrivacyProjectScopeService.create({
      repository: MemoryDataPrivacyProjectScopeRepository.create({
        projects: [dataPrivacyTestPlacement()],
      }),
    }),
    selfHosted: false,
    entitlements,
    payers: PiiRedactionPayerService.create({ featureFlags, billing, now }),
    allowance: {
      capOf: async () => {
        capReads.push(ORGANIZATION_ID);
        return cap;
      },
    },
    financing: financingOverMemory({ featureFlags, now }).financing,
    checkPayers: everyCheckPriced,
    log: { warn: () => void 0 },
    now,
  });
  const route = () => routing.routingOf({ projectId: PROJECT_ID });
  const later = (ms: number) => {
    clock.now += ms;
  };
  return {
    routing,
    route,
    later,
    billingAnswer,
    payerReads,
    ranOutNotices,
    flagReads,
    planReads,
    capReads,
  };
}

const priced = { kind: "model", organizationId: ORGANIZATION_ID, priced: true } as const;

describe("given release_strict_credits on for an organization that accepted Strict's price", () => {
  /** @scenario "A Strict check is routed by its payer" */
  it.each(["credits", "monthly_bill"] as const)(
    "routes the batch to the model, priced, when the payer is %s",
    async (payer) => {
      const { route, payerReads } = setup({ payer });

      expect(await route()).toEqual(priced);
      expect(payerReads).toEqual([ORGANIZATION_ID]);
    },
  );

  /** @scenario "A Strict check is routed by its payer" */
  it.each(["none", "unknown"] as const)(
    "routes the batch to Presidio, counted as no_credits, when the payer is %s",
    async (payer) => {
      const { route } = setup({ payer });

      expect(await route()).toEqual({
        kind: "no_credits",
        organizationId: ORGANIZATION_ID,
        firstInAMinute: true,
      });
    },
  );

  /** @scenario "Routing tells billing once a minute when nobody pays" */
  it("tells billing once a minute that nobody pays, and nothing for an unknown payer", async () => {
    const none = setup({ payer: "none" });
    const unknown = setup({ payer: "unknown" });

    await none.route();
    await none.route();
    await unknown.route();

    expect(none.ranOutNotices).toEqual([ORGANIZATION_ID]);
    expect(unknown.ranOutNotices).toEqual([]);
  });

  describe("given the unknown-is-never-free invariant and an unknown payer", () => {
    it("never routes an organization whose balance read was unknown to the model", async () => {
      const { route, later } = setup({ payer: "unknown" });

      const routings = [await route(), (later(MINUTE_MS + 1), await route())];

      expect(routings.map(({ kind }) => kind)).toEqual(["no_credits", "no_credits"]);
    });
  });

  describe("when billing's payer read throws", () => {
    /** @scenario "A payer read that fails is never free" */
    it("routes the batch to Presidio as routing_error and asks again on the next batch", async () => {
      const { route, payerReads } = setup({ payerFails: true });

      expect(await route()).toEqual({ kind: "routing_error", organizationId: ORGANIZATION_ID });
      expect((await route()).kind).toBe("routing_error");
      expect(payerReads).toEqual([ORGANIZATION_ID, ORGANIZATION_ID]);
    });
  });

  describe("when two Strict batches run within 60 seconds", () => {
    /** @scenario "The payer is read once a minute per organisation" */
    it("asks billing once, logs the refusal once, and asks again after the minute", async () => {
      const { route, later, payerReads } = setup({ payer: "none" });

      const first = await route();
      later(MINUTE_MS - 1);
      const second = await route();
      expect(payerReads).toEqual([ORGANIZATION_ID]);
      expect([first, second]).toEqual([
        expect.objectContaining({ kind: "no_credits", firstInAMinute: true }),
        expect.objectContaining({ kind: "no_credits", firstInAMinute: false }),
      ]);

      later(1);
      await route();
      expect(payerReads).toEqual([ORGANIZATION_ID, ORGANIZATION_ID]);
    });
  });

  describe("when no organization admin accepted the price", () => {
    it("stays not_accepted and never asks billing", async () => {
      const { route, payerReads } = setup({ accepted: false });

      expect((await route()).kind).toBe("not_accepted");
      expect(payerReads).toEqual([]);
    });
  });

  describe("when a free organization with no credits buys some", () => {
    /** @scenario "Strict checks go to the model once credits land" */
    it("keeps Presidio inside the routing cache, then routes the next batch to the model", async () => {
      const { route, later, billingAnswer } = setup({ payer: "none" });
      expect((await route()).kind).toBe("no_credits");

      billingAnswer.payer = "credits";
      later(MINUTE_MS - 1);
      expect((await route()).kind).toBe("no_credits");
      later(1);
      expect(await route()).toEqual(priced);
    });
  });
});

describe("given release_strict_credits off for an organization that accepted Strict's price", () => {
  /** @scenario "With the flag off routing is unchanged" */
  it.each(["credits", "none", "unknown"] as const)(
    "routes the batch to the model, priced as before, and never asks billing (payer %s)",
    async (payer) => {
      const { route, payerReads } = setup({ released: false, payer });

      expect(await route()).toEqual(priced);
      expect(payerReads).toEqual([]);
    },
  );

  /** @scenario "With the flag off routing is unchanged" */
  it("keeps an unaccepted organization not_accepted", async () => {
    const { route, payerReads } = setup({ released: false, accepted: false });

    expect((await route()).kind).toBe("not_accepted");
    expect(payerReads).toEqual([]);
  });
});

describe("given an organization on the free list", () => {
  /** @scenario "The free list still wins" */
  it("routes the batch to the model at a price of zero without asking billing", async () => {
    const { route, payerReads, flagReads } = setup({ free: true, payer: "none" });

    expect(await route()).toEqual({
      kind: "model",
      organizationId: ORGANIZATION_ID,
      priced: false,
    });
    expect(payerReads).toEqual([]);
    expect(flagReads).not.toContain(STRICT_CREDITS_FLAG);
  });
});

describe("given release_strict_credits on and billing saying nobody pays", () => {
  /** @scenario "Evaluator and guardrail checks are not routed by the payer" */
  it("routes an evaluator or guardrail check by its plan, as before, never asking billing", async () => {
    const { routing, payerReads, planReads } = setup({ payer: "none" });

    expect(await routing.evaluationRoutingOf({ projectId: PROJECT_ID })).toEqual(priced);
    expect(planReads).toEqual([ORGANIZATION_ID]);
    expect(payerReads).toEqual([]);
  });
});

describe("given release_strict_credits and the free allowance on for a free organization", () => {
  /** @scenario "A free organisation nobody pays for runs the model while its allowance is left" */
  it("routes the batch to the model, priced, when nobody pays and allowance is left", async () => {
    const { route } = setup({ payer: "none", cap: "allowance_left" });

    expect(await route()).toEqual(priced);
  });

  /** @scenario "A free organisation nobody pays for, past its allowance, is counted as no_credits" */
  it("routes the batch to Presidio as no_credits when nobody pays and the allowance is used", async () => {
    const { route } = setup({ payer: "none", cap: "allowance_used" });

    expect(await route()).toEqual({
      kind: "no_credits",
      organizationId: ORGANIZATION_ID,
      firstInAMinute: true,
    });
  });

  /** @scenario "Credits pay before the allowance is asked" */
  it("routes the batch to the model on credits without reading the allowance", async () => {
    const { route, capReads } = setup({ payer: "credits", cap: "allowance_used" });

    expect(await route()).toEqual(priced);
    expect(capReads).toEqual([]);
  });

  /** @scenario "An unknown payer does not reach the allowance" */
  it("routes the batch to Presidio as no_credits when the payer is unknown", async () => {
    const { route, capReads } = setup({ payer: "unknown", cap: "allowance_left" });

    expect((await route()).kind).toBe("no_credits");
    expect(capReads).toEqual([]);
  });
});
