/**
 * Where a call of the public redact API goes: the model or a named refusal, never Presidio.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createDataPrivacyTestScopes,
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { PII_REDACTION_MODEL_FREE_FLAG } from "../../rules/pii-redaction-model.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { PiiRedactionModelRoutingService } from "../pii-redaction-model-routing.service.ts";

const ORGANIZATION_ID = dataPrivacyTestPlacement().organizationId;

function routingWith({
  configured = true,
  flag = true,
  freeList = false,
  selfHosted = false,
  freePlan = false,
  enterprise = true,
  accepted = true,
  unreadable = false,
}: {
  configured?: boolean;
  flag?: boolean;
  freeList?: boolean;
  selfHosted?: boolean;
  freePlan?: boolean;
  enterprise?: boolean;
  accepted?: boolean;
  unreadable?: boolean;
} = {}) {
  return PiiRedactionModelRoutingService.create({
    model: { isConfigured: async () => configured },
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key) => {
        if (unreadable) throw new Error("feature flag service unreachable");
        return key === PII_REDACTION_MODEL_FREE_FLAG ? freeList : flag;
      },
    }),
    organizations: createApiFixture<OrganizationApi>({
      isPiiRedactionModelAccepted: async () => accepted,
    }),
    scopes: DataPrivacyProjectScopeService.create({ repository: createDataPrivacyTestScopes() }),
    selfHosted,
    entitlements: createApiFixture<EntitlementApi>({
      getActivePlan: async () =>
        ({ free: freePlan, type: enterprise ? "ENTERPRISE" : "FREE" }) as Plan,
    }),
    metrics: { modelFellBack: () => {} },
    now: () => 0,
  });
}

const routingOf = (routing: PiiRedactionModelRoutingService) =>
  routing.redactApiRoutingOf({ projectId: dataPrivacyTestGraph.projectId });

describe("PiiRedactionModelRoutingService.redactApiRoutingOf", () => {
  describe("given a Cloud organization on a paid plan that accepted the price", () => {
    it("routes to the model, priced", async () => {
      expect(await routingOf(routingWith())).toEqual({
        kind: "model",
        organizationId: ORGANIZATION_ID,
        priced: true,
      });
    });
  });

  describe("given a Cloud organization on the free list", () => {
    /** @scenario "The free list does not reach the redact API" */
    it("still prices the call", async () => {
      expect(await routingOf(routingWith({ freeList: true }))).toMatchObject({
        kind: "model",
        priced: true,
      });
    });

    it("still needs a paid plan", async () => {
      expect(await routingOf(routingWith({ freeList: true, freePlan: true }))).toEqual({
        kind: "not_subscribed",
      });
    });
  });

  describe("given a Cloud organization on the Free plan", () => {
    /** @scenario "An organization on the Free plan is asked to upgrade" */
    it("refuses it as not subscribed", async () => {
      expect(await routingOf(routingWith({ freePlan: true }))).toEqual({
        kind: "not_subscribed",
      });
    });
  });

  describe("given a paid Cloud organization whose admin did not accept the price", () => {
    it("refuses it as not accepted", async () => {
      expect(await routingOf(routingWith({ accepted: false }))).toEqual({ kind: "not_accepted" });
    });
  });

  describe("given the model is not configured or its flag is off", () => {
    it.each([{ configured: false }, { flag: false }])(
      "refuses %o as not enabled",
      async (setup) => {
        expect(await routingOf(routingWith(setup))).toEqual({ kind: "not_enabled" });
      },
    );
  });

  describe("given a self-hosted install", () => {
    it("routes a licensed one to the model, unpriced", async () => {
      expect(await routingOf(routingWith({ selfHosted: true }))).toEqual({
        kind: "model",
        organizationId: ORGANIZATION_ID,
        priced: false,
      });
    });

    it("refuses one without the Enterprise license", async () => {
      expect(await routingOf(routingWith({ selfHosted: true, enterprise: false }))).toEqual({
        kind: "not_licensed",
      });
    });
  });

  describe("given a read that fails", () => {
    /** @scenario "A routing that cannot be read is a retryable error, never Presidio" */
    it("throws instead of falling back", async () => {
      await expect(routingOf(routingWith({ unreadable: true }))).rejects.toThrow(
        "feature flag service unreachable",
      );
    });
  });
});
