/**
 * @vitest-environment node
 * Who may start hiding names and places, through the whole module: Essential never does, and on
 * LangWatch Cloud a new rule needs the accepted price.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type DataPrivacyConfig,
  type DataPrivacyScope,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import {
  type BillingApi,
  type CreditPayer,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";
import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { organizationId, projectId } = dataPrivacyTestGraph;
const ORGANIZATION: DataPrivacyScope = { scopeType: "ORGANIZATION", scopeId: organizationId };
const PROJECT: DataPrivacyScope = { scopeType: "PROJECT", scopeId: projectId };
const STRICT: DataPrivacyConfig = { pii: { level: "strict" } };
const ESSENTIAL: DataPrivacyConfig = { pii: { level: "essential" } };
const REFUSED = { code: "pii_names_price_not_accepted", httpStatus: 409 };
const UNPAID = { code: "pii_names_payment_required", httpStatus: 409 };
const TEXT = "My name is Julia Brandt from Berlin, passport number X1234567, julia@example.com";

const custom = (...entities: string[]): DataPrivacyConfig => ({
  pii: { level: "custom", entities },
});

/** An organization on Cloud; `before` holds the rules it had before any price existed. */
async function organization({
  accepted = false,
  modelOffered = true,
  keptFree = false,
  selfHosted = false,
  payer,
  plan = "unread",
  before = [],
}: {
  accepted?: boolean;
  modelOffered?: boolean;
  keptFree?: boolean;
  selfHosted?: boolean;
  /** Who billing says pays; named, prepaid credits are released. */
  payer?: CreditPayer;
  plan?: "free" | "paid" | "unread";
  before?: { scope: DataPrivacyScope; config: DataPrivacyConfig }[];
} = {}) {
  const app = await createDataPrivacyTestApp({
    directory: MemoryDataPrivacyDirectoryRepository.create({ scopeOrganizationId: organizationId }),
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
        hasPermission: async ({ permission }) => permission !== "organization:manage",
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) =>
          (modelOffered && key === PII_REDACTION_MODEL_FLAG) ||
          (payer !== undefined && key === STRICT_CREDITS_FLAG) ||
          (keptFree && key === PII_REDACTION_MODEL_FREE_FLAG),
      }),
      billing: createApiFixture<BillingApi>(
        payer ? { getCreditPayer: async () => ({ payer, balanceNanoUsd: null }) } : {},
      ),
      entitlements: createApiFixture<EntitlementApi>(
        plan === "unread"
          ? {}
          : { getActivePlan: async () => ({ free: plan === "free" }) as never },
      ),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => accepted,
        getPiiPriceAcceptances: async () => ({
          organizationAcceptedAt: accepted ? 1_000 : null,
          checksAcceptedAt: null,
          checksSetByStaff: false,
        }),
      }),
    },
    settings: { isSaas: !selfHosted },
  });
  if (keptFree) await app.setPiiModelKeptFree({ organizationId, keptFree: true });
  for (const { scope, config } of before) {
    await app.setForScope({ organizationId, scope, personalOnly: false, config });
  }
  return {
    app,
    save: ({
      config,
      scope = PROJECT,
      userId = "user-member",
    }: {
      config: DataPrivacyConfig;
      scope?: DataPrivacyScope;
      /** Null for an organization key. */
      userId?: string | null;
    }) =>
      app.setOrganizationScopeRule({ organizationId, scope, personalOnly: false, config, userId }),
    storedPii: async (scope: DataPrivacyScope = PROJECT) =>
      (await app.listOrganizationRules({ organizationId })).find(
        (rule) => rule.scopeId === scope.scopeId,
      )?.config.pii,
    storeSpan: async (text: string) => {
      const span = spanWith(text);
      await app.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: projectId,
      });
      return {
        text: span.attributes[0]?.value.stringValue,
        isMarked: span.attributes.some(({ key }) => key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR),
      };
    },
  };
}

function spanWith(value: string): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: value } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

describe("given an organization on Essential", () => {
  describe.each([
    { rule: "with no rule", before: [] },
    { rule: "by its own rule", before: [{ scope: ORGANIZATION, config: ESSENTIAL }] },
  ])("when it sends a name, a city and a passport number $rule", ({ before }) => {
    /** @scenario "Essential leaves names, places and named numbers in spans, logs and metrics" */
    it("hides the email address alone in spans, logs and metrics", async () => {
      const { app, storeSpan } = await organization({ before });
      const log = { body: TEXT, attributes: { customer: TEXT }, resourceAttributes: {} };
      const metric = { attributes: { customer: TEXT }, resourceAttributes: {} };
      const kept = TEXT.replace("julia@example.com", "[EMAIL_ADDRESS]");

      const span = await storeSpan(TEXT);
      await app.redactLog(log, "ESSENTIAL", projectId);
      await app.redactMetricAttributes(metric, "ESSENTIAL", projectId);

      expect(span).toEqual({ text: kept, isMarked: false });
      expect(log).toMatchObject({ body: kept, attributes: { customer: kept } });
      expect(metric.attributes.customer).toBe(kept);
    });
  });
});

describe("given a PII evaluator without a payer", () => {
  describe("when it checks a text with a name", () => {
    /** @scenario "A PII evaluator without a payer is refused, not checked for free" */
    it("is told a paid plan is needed and finds nothing", async () => {
      const org = await dataPrivacyOverMemory({ paid: false });

      const answer = org.app.evaluatePiiOnModel({
        projectId,
        text: TEXT,
        entities: ["person", "location"],
        minThreshold: 0.5,
      });

      await expect(answer).rejects.toMatchObject({ code: "pii_model_plan_required" });
      expect(org.modelCalls()).toEqual([]);
    });
  });
});

describe("given an organization on Cloud whose admins never accepted the price", () => {
  describe("when a member sets a project's rule to Strict", () => {
    /** @scenario "A new Strict rule without the accepted price is refused" */
    it("refuses the save, naming who can accept, and keeps the rule", async () => {
      const acme = await organization({ before: [{ scope: PROJECT, config: ESSENTIAL }] });

      await expect(acme.save({ config: STRICT })).rejects.toMatchObject(REFUSED);

      await expect(acme.storedPii()).resolves.toEqual(ESSENTIAL.pii);
    });
  });

  describe("when a member saves a Custom rule", () => {
    /** @scenario "A new Custom rule that ticks names or locations is refused the same way" */
    it("refuses names or locations and stores any other choice", async () => {
      const acme = await organization();

      await expect(acme.save({ config: custom("EMAIL_ADDRESS", "PERSON") })).rejects.toMatchObject(
        REFUSED,
      );
      await expect(acme.save({ config: custom("LOCATION") })).rejects.toMatchObject(REFUSED);
      await acme.save({ config: custom("EMAIL_ADDRESS") });

      await expect(acme.storedPii()).resolves.toEqual(custom("EMAIL_ADDRESS").pii);
    });
  });

  describe("when an organization key writes Strict", () => {
    /** @scenario "An API key cannot start hiding names without the accepted price" */
    it("refuses the rule, the level and the question whether it can be set", async () => {
      const { app, save, storedPii } = await organization();

      await expect(save({ config: STRICT, userId: null })).rejects.toMatchObject(REFUSED);
      await expect(app.setPiiRedactionLevel({ projectId, level: "STRICT" })).rejects.toMatchObject(
        REFUSED,
      );
      await expect(
        app.assertPiiRedactionLevelSettable({ projectId, level: "STRICT" }),
      ).rejects.toMatchObject(REFUSED);

      await expect(storedPii()).resolves.toBeUndefined();
    });
  });

  describe("when a project already had a Strict rule", () => {
    const before = [{ scope: PROJECT, config: STRICT }];

    /** @scenario "A rule that already hides names keeps saving and working without the price" */
    it("stores its changes and hides names in the next trace", async () => {
      const { app, save, storedPii, storeSpan } = await organization({ before });
      const exceptions: DataPrivacyConfig = {
        pii: { level: "strict", exceptPatterns: ["ORDER-\\d+"] },
      };

      await save({ config: exceptions });
      await app.setPiiRedactionLevel({ projectId, level: "STRICT" });

      await expect(storedPii()).resolves.toEqual(exceptions.pii);
      expect((await storeSpan(TEXT)).text).not.toMatch(/Julia|Berlin|X1234567/);
    });

    /** @scenario "A Strict rule with exceptions still hides a number found by its name" */
    it("hides a named number and keeps the excepted one, in spans, logs and metrics", async () => {
      const config: DataPrivacyConfig = {
        pii: { level: "strict", exceptPatterns: ["customer number ORDER\\d+", "ORDER\\d+"] },
      };
      const { app, storeSpan } = await organization({ before: [{ scope: PROJECT, config }] });
      const text = "passport number X1234567, customer number ORDER12345";
      const kept = "passport number [PERSONAL_ID_NUMBER], customer number ORDER12345";
      const log = { body: text, attributes: {}, resourceAttributes: {} };
      const metric = { attributes: { note: text }, resourceAttributes: {} };

      const span = await storeSpan(text);
      await app.redactLog(log, "ESSENTIAL", projectId);
      await app.redactMetricAttributes(metric, "ESSENTIAL", projectId);

      expect([span.text, log.body, metric.attributes.note]).toEqual([kept, kept, kept]);
    });

    /** @scenario "Leaving Strict without the price does not lead back to it" */
    it("refuses Strict again once it was set to Essential", async () => {
      const { save } = await organization({ before });

      await save({ config: ESSENTIAL });

      await expect(save({ config: STRICT })).rejects.toMatchObject(REFUSED);
    });
  });

  describe("when the organization's own rule already was Strict", () => {
    /** @scenario "A project under a Strict organization may have a Strict rule of its own" */
    it.each([
      { project: "with no rule", own: [] },
      { project: "on Essential", own: [{ scope: PROJECT, config: ESSENTIAL }] },
    ])("stores a Strict rule on a project $project", async ({ own }) => {
      const { save, storedPii } = await organization({
        before: [{ scope: ORGANIZATION, config: STRICT }, ...own],
      });

      await save({ config: STRICT });

      await expect(storedPii()).resolves.toEqual(STRICT.pii);
    });
  });
});

describe("given an organization whose admin accepted the price", () => {
  /** @scenario "Once an admin accepted the price any new rule may hide names" */
  it("stores a new Strict rule of a member and of an organization key", async () => {
    const { save, storedPii } = await organization({ accepted: true });

    await save({ config: STRICT });
    await save({ config: STRICT, scope: ORGANIZATION, userId: null });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
    await expect(storedPii(ORGANIZATION)).resolves.toEqual(STRICT.pii);
  });
});

describe("given no price could be accepted", () => {
  /** @scenario "No one is asked for a price that cannot be accepted or does not exist" */
  it.each([
    { who: "a self-hosted install", setup: { selfHosted: true } },
    {
      who: "a paying organization the model is not offered to",
      setup: { modelOffered: false, plan: "paid" },
    },
    { who: "an organization staff keep free", setup: { keptFree: true } },
  ] as const)("stores a new Strict rule of $who", async ({ setup }) => {
    const { save, storedPii } = await organization(setup);

    await save({ config: STRICT });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
  });
});

describe("given prepaid credits are released to an organization", () => {
  describe("when its admin accepted the price and it cannot pay", () => {
    /** @scenario "The accepted price is not enough without credits or a monthly bill" */
    it.each([STRICT, custom("PERSON")])(
      "refuses a new rule that hides names: %j",
      async (config) => {
        const { save, storedPii } = await organization({ accepted: true, payer: "none" });

        await expect(save({ config })).rejects.toMatchObject({
          ...UNPAID,
          meta: { reason: "no_credits" },
        });

        await expect(storedPii()).resolves.toBeUndefined();
      },
    );

    /** @scenario "A rule that already hides names keeps saving and working without a way to pay" */
    it("stores a change to its Strict rule and hides names in the next trace", async () => {
      const { save, storedPii, storeSpan } = await organization({
        payer: "none",
        before: [{ scope: PROJECT, config: STRICT }],
      });
      const exceptions: DataPrivacyConfig = {
        pii: { level: "strict", exceptPatterns: ["ORDER-\\d+"] },
      };

      await save({ config: exceptions });

      await expect(storedPii()).resolves.toEqual(exceptions.pii);
      expect((await storeSpan(TEXT)).text).not.toMatch(/Julia|Berlin|X1234567/);
    });
  });

  describe("when it can pay", () => {
    /** @scenario "Credits or a monthly bill let the accepted price hide names" */
    it.each(["credits", "monthly_bill"] as const)(
      "stores a new Strict rule on %s",
      async (payer) => {
        const { save, storedPii } = await organization({ accepted: true, payer });

        await save({ config: STRICT });

        await expect(storedPii()).resolves.toEqual(STRICT.pii);
      },
    );

    /** @scenario "A way to pay does not replace the accepted price" */
    it("still asks for the accepted price", async () => {
      const { save } = await organization({ payer: "credits" });

      await expect(save({ config: STRICT })).rejects.toMatchObject(REFUSED);
    });
  });

  describe("when billing cannot say who pays", () => {
    /** @scenario "A balance that cannot be read asks for another try" */
    it("refuses as temporarily unavailable and stores nothing", async () => {
      const { save, storedPii } = await organization({ accepted: true, payer: "unknown" });

      await expect(save({ config: STRICT })).rejects.toMatchObject({
        code: "hosted_service_unavailable",
        httpStatus: 503,
      });

      await expect(storedPii()).resolves.toBeUndefined();
    });
  });
});

describe("given an organization the model is not offered to", () => {
  /** @scenario "A free organization the model is not offered to cannot start hiding names" */
  it("refuses a new Strict rule on a free plan", async () => {
    const { save } = await organization({ modelOffered: false, plan: "free" });

    await expect(save({ config: STRICT })).rejects.toMatchObject({
      ...UNPAID,
      meta: { reason: "free_plan" },
    });
  });

  /** @scenario "A free organization the model is not offered to cannot start hiding names" */
  it.each(["paid", "unread"] as const)("stores it on a plan that is %s", async (plan) => {
    const { save, storedPii } = await organization({ modelOffered: false, plan });

    await save({ config: STRICT });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
  });
});
