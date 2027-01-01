/**
 * @vitest-environment node
 * An organization LangWatch pays the PII model for, through the whole module: what its admins can
 * change, what accepting the price does, and what the monthly cap stops.
 * Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import type { AuthzApi, AuthzCanBatchByIdsInput } from "@langwatch/authz-contract";
import {
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  type DataPrivacyConfig,
  type DataPrivacyScope,
} from "@langwatch/data-privacy-contract";
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type {
  BillingApi,
  PiiChargeability,
  PiiFinancingCapNotice,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import { utcMonthStartOf } from "../../rules/pii-model-financing.rules.ts";
import {
  PII_CHECKS_NEED_PAYER_FLAG,
  PII_CHECKS_UNPAID_FLAG,
  PII_FINANCING_CAP_LIFTED_FLAG,
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { freeCalls } from "../../services/__tests__/pii-model-financing.fixture.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { organizationId, projectId } = dataPrivacyTestGraph;
const ADMIN = "user-admin";
const PROJECT_ADMIN = "user-project-admin";
const USD = 1_000_000_000;

const ORGANIZATION: DataPrivacyScope = { scopeType: "ORGANIZATION", scopeId: organizationId };
const PROJECT: DataPrivacyScope = { scopeType: "PROJECT", scopeId: projectId };
const STRICT: DataPrivacyConfig = { pii: { level: "strict" } };
const ESSENTIAL: DataPrivacyConfig = { pii: { level: "essential" } };
const ACCEPTANCE_REQUIRED = { code: "pii_financing_acceptance_required" };

/** The admin manages everything; the project admin everything but the organization. */
const permissions = createApiFixture<AuthzApi>({
  checkScopeLineage: async () => ({ kind: "consistent" }),
  hasPermission: async ({ userId, permission }) =>
    userId === ADMIN || permission !== "organization:manage",
  canBatchByIds: async (input: AuthzCanBatchByIdsInput) => ({
    teams: new Map(input.teams.map((team) => [team.teamId, true])),
    projects: new Map(input.projects.map((project) => [project.projectId, true])),
    organizationRole: null,
  }),
});

function channelAnswering(redacted: string) {
  const channel = MemoryPresidioChannel.create({ endpoint: "http://analyser:8080" });
  for (let call = 0; call < 4; call++) {
    channel.answerWith({
      kind: "detected",
      results: [{ status: "processed", raw_response: { anonymized: redacted, results: [] } }],
    });
  }
  return { channel, calls: () => channel.batches.filter((batch) => batch.texts.length > 0).length };
}

/** One organization with a Strict organization rule, written as staff do. */
async function organization({
  freeListed = true,
  selfHosted = false,
  costUsd = 0,
  characters = 0,
  chargeability = "chargeable",
  capLifted = false,
  payerFlags = [],
  readPlan = async () => ({ free: false }),
}: {
  freeListed?: boolean;
  selfHosted?: boolean;
  /** What its unpriced model calls already cost this month. */
  costUsd?: number;
  /** The characters those calls were of. */
  characters?: number;
  /** Billing's answer to whether an acceptance could be charged. */
  chargeability?: PiiChargeability;
  /** Whether an operator let its check run past the cap. */
  capLifted?: boolean;
  /** The release flags on for its PII evaluators, guardrails and API calls. */
  payerFlags?: string[];
  readPlan?: () => Promise<{ free: boolean }>;
} = {}) {
  const model = channelAnswering("<redacted by the model>");
  const presidio = channelAnswering("<redacted by Presidio>");
  const outcomes = MemoryPiiRedactionOutcomeRepository.create();
  const monthStart = utcMonthStartOf(nowInstant().epochMilliseconds);
  await outcomes.addTallies([
    freeCalls({
      organizationId,
      day: monthStart,
      characters,
      costNanoUsd: costUsd * USD,
    }),
  ]);
  const acceptance = { accepted: false };
  const acceptances: string[] = [];
  const notices: PiiFinancingCapNotice[] = [];
  const notChargeable: string[] = [];
  const priced: PiiRedactionSpendPricedEventData[] = [];
  const app = await createDataPrivacyTestApp({
    directory: MemoryDataPrivacyDirectoryRepository.create({
      lineage: {
        projectId,
        name: "Support bot",
        teamId: dataPrivacyTestGraph.teamId,
        organizationId,
        organizationName: "Acme",
      },
      directory: {
        organizationName: "Acme",
        departments: [],
        teams: [],
        projects: [
          {
            id: projectId,
            name: "Support bot",
            teamId: dataPrivacyTestGraph.teamId,
            archived: false,
          },
        ],
        groups: [],
      },
      scopeOrganizationId: organizationId,
    }),
    repositories: { outcomes },
    dependencies: {
      permissions,
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) =>
          key === PII_REDACTION_MODEL_FLAG ||
          (freeListed && key === PII_REDACTION_MODEL_FREE_FLAG) ||
          (capLifted && key === PII_FINANCING_CAP_LIFTED_FLAG) ||
          payerFlags.includes(key),
      }),
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () => (await readPlan()) as never,
      }),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => acceptance.accepted,
        getPiiPriceAcceptances: async () => ({
          organizationAcceptedAt: acceptance.accepted ? 1_000 : null,
          checksAcceptedAt: null,
          checksSetByStaff: false,
        }),
        recordPiiRedactionModelAcceptance: async ({ userId }) => {
          acceptances.push(userId);
          acceptance.accepted = true;
        },
      }),
      billing: createApiFixture<BillingApi>({
        noticePiiFinancingCapReached: async (notice) => {
          notices.push(notice);
          return true;
        },
        getPiiChargeability: async () => chargeability,
        noticePiiNotChargeable: async (input) => {
          notChargeable.push(input.organizationId);
        },
      }),
    },
    settings: {
      isSaas: !selfHosted,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
    },
    channels: async () => ({
      presidio: presidio.channel,
      piiRedactionModel: model.channel,
      dlp: MemoryGoogleDlpChannel.create(),
    }),
  });
  app.connectSpendCommands({
    recordSpendPriced: {
      send: async (fact: PiiRedactionSpendPricedEventData) => {
        priced.push(fact);
      },
    },
  } as never);
  await app.setForScope({
    organizationId,
    scope: ORGANIZATION,
    personalOnly: false,
    config: STRICT,
  });

  const save = (input: {
    config: DataPrivacyConfig;
    userId?: string | null;
    scope?: DataPrivacyScope;
    acceptPaidPii?: boolean;
  }) =>
    app.setOrganizationScopeRule({
      organizationId,
      scope: input.scope ?? ORGANIZATION,
      personalOnly: false,
      config: input.config,
      userId: input.userId === undefined ? ADMIN : input.userId,
      acceptPaidPii: input.acceptPaidPii,
    });
  const storedPii = async (scope: DataPrivacyScope = ORGANIZATION) =>
    (await app.listOrganizationRules({ organizationId })).find(
      (rule) => rule.scopeId === scope.scopeId,
    )?.config.pii;
  const financing = async () =>
    (await app.getOrganizationSnapshot({ organizationId, userId: ADMIN })).piiModelFinancing;
  const sendSpan = async (spanId: string, text = "Maria asked about it.") => {
    const span: OtlpSpan = {
      traceId: "trace-1",
      spanId,
      name: "llm",
      kind: 1,
      startTimeUnixNano: "1",
      endTimeUnixNano: "2",
      attributes: [{ key: "langwatch.input", value: { stringValue: text } }],
      events: [],
      links: [],
      status: {},
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    };
    await app.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: projectId,
    });
    return {
      text: span.attributes[0]?.value.stringValue,
      marked: span.attributes.some(({ key }) => key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR),
    };
  };
  const sendTrace = async (spanId: string, text?: string) => (await sendSpan(spanId, text)).text;
  return {
    app,
    save,
    storedPii,
    financing,
    sendSpan,
    sendTrace,
    model,
    presidio,
    priced,
    acceptances,
    notices,
    notChargeable,
    monthStart,
  };
}

describe("given an organization LangWatch pays the PII model for", () => {
  describe("when an admin changes PII without accepting the price", () => {
    /** @scenario "A financed organization's PII change is refused until an admin accepts the price" */
    it("refuses the save and keeps the rule and the financing", async () => {
      const acme = await organization();

      await expect(acme.save({ config: ESSENTIAL })).rejects.toMatchObject(ACCEPTANCE_REQUIRED);

      await expect(acme.storedPii()).resolves.toEqual(STRICT.pii);
      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
      expect(acme.acceptances).toEqual([]);
    });
  });

  describe("when an admin accepts the price with the change", () => {
    /** @scenario "Accepting the price saves the change and ends the financing" */
    it("stores it, records the acceptance, prices the next trace and asks no more", async () => {
      const acme = await organization();
      await acme.sendTrace("span-before");
      const exceptions: DataPrivacyConfig = {
        pii: { level: "strict", exceptPatterns: ["ORDER-\\d+"] },
      };

      await acme.save({ config: exceptions, acceptPaidPii: true });
      await acme.sendTrace("span-after");

      await expect(acme.storedPii()).resolves.toEqual(exceptions.pii);
      await expect(acme.financing()).resolves.toEqual({ kind: "ended" });
      expect(acme.acceptances).toEqual([ADMIN]);
      expect(acme.priced.map((fact) => fact.priceNanoUsd > 0)).toEqual([false, true]);
      await expect(acme.save({ config: ESSENTIAL })).resolves.toMatchObject({ config: ESSENTIAL });
    });
  });

  describe("when an admin accepts a price no bill can charge", () => {
    /** @scenario "An acceptance that cannot be charged is refused and changes nothing" */
    it("saves nothing, keeps the financing and its cap, and tells operators", async () => {
      const acme = await organization({ chargeability: "not_chargeable" });

      await expect(acme.save({ config: ESSENTIAL, acceptPaidPii: true })).rejects.toMatchObject({
        code: "pii_financing_not_chargeable",
      });

      await expect(acme.storedPii()).resolves.toEqual(STRICT.pii);
      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
      expect(acme.acceptances).toEqual([]);
      expect(acme.notChargeable).toEqual([organizationId]);
      await acme.sendTrace("span-1");
      expect(acme.priced.map((fact) => fact.priceNanoUsd)).toEqual([0]);
    });

    /** @scenario "An acceptance whose bill could not be read asks to try again" */
    it("saves nothing and tells no operator when the bill could not be read", async () => {
      const acme = await organization({ chargeability: "unknown" });

      await expect(acme.save({ config: ESSENTIAL, acceptPaidPii: true })).rejects.toMatchObject({
        httpStatus: 503,
      });

      await expect(acme.storedPii()).resolves.toEqual(STRICT.pii);
      expect(acme.acceptances).toEqual([]);
      expect(acme.notChargeable).toEqual([]);
    });
  });

  describe("when an admin accepts the price without changing a setting", () => {
    const accept = { organizationId, userId: ADMIN };

    /** @scenario "Accepting the price alone ends the financing" */
    it("ends the financing and leaves the rules as they were", async () => {
      const acme = await organization();

      await acme.app.acceptPiiRedactionModel(accept);

      await expect(acme.financing()).resolves.toEqual({ kind: "ended" });
      await expect(acme.storedPii()).resolves.toEqual(STRICT.pii);
      expect(acme.acceptances).toEqual([ADMIN]);
    });

    /** @scenario "Accepting the price alone ends the financing" */
    it("refuses it when no bill can charge it", async () => {
      const acme = await organization({ chargeability: "not_chargeable" });

      await expect(acme.app.acceptPiiRedactionModel(accept)).rejects.toMatchObject({
        code: "pii_financing_not_chargeable",
      });

      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
    });
  });

  describe("when an admin saves a rule that leaves PII as it was", () => {
    /** @scenario "A change that leaves PII as it was is saved without the acceptance" */
    it("stores it and keeps paying", async () => {
      const acme = await organization();
      const config: DataPrivacyConfig = {
        pii: { level: "strict", exceptPatterns: [] },
        categories: { input: { disposition: "drop" } },
      };

      await expect(acme.save({ config })).resolves.toMatchObject({ config });

      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
    });
  });

  describe("when an admin removes a rule that sets PII", () => {
    /** @scenario "Removing a rule with PII settings needs the acceptance too" */
    it("refuses the removal until the price is accepted", async () => {
      const acme = await organization();
      const target = {
        organizationId,
        scope: ORGANIZATION,
        personalOnly: false,
        userId: ADMIN,
      };

      await expect(acme.app.removeOrganizationScopeRule(target)).rejects.toMatchObject(
        ACCEPTANCE_REQUIRED,
      );
      await expect(acme.storedPii()).resolves.toEqual(STRICT.pii);

      await acme.app.removeOrganizationScopeRule({ ...target, acceptPaidPii: true });
      await expect(acme.storedPii()).resolves.toBeUndefined();
      await expect(acme.financing()).resolves.toEqual({ kind: "ended" });
    });
  });

  describe("when a project admin sends the acceptance", () => {
    /** @scenario "Only an organization admin can end the financing" */
    it("refuses the save and records nothing", async () => {
      const acme = await organization();

      await expect(
        acme.app.setScopeRule({
          projectId,
          scope: PROJECT,
          personalOnly: false,
          config: ESSENTIAL,
          userId: PROJECT_ADMIN,
          acceptPaidPii: true,
        }),
      ).rejects.toMatchObject(ACCEPTANCE_REQUIRED);

      expect(acme.acceptances).toEqual([]);
      await expect(acme.storedPii(PROJECT)).resolves.toBeUndefined();
    });
  });

  describe("when the accepted rule is refused for another reason", () => {
    /** @scenario "A save refused for another reason leaves the organization financed" */
    it("keeps paying", async () => {
      const acme = await organization();

      await expect(
        acme.save({
          config: { pii: { level: "strict", exceptPatterns: ["("] } },
          acceptPaidPii: true,
        }),
      ).rejects.toMatchObject({ code: "data_privacy_config_invalid" });

      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
      expect(acme.acceptances).toEqual([]);
    });
  });

  describe("when a project admin turns redaction on in the evaluator editor", () => {
    /** @scenario "Turning redaction on from off in the evaluator editor is not asked" */
    it("turns it on at Essential and keeps paying", async () => {
      const acme = await organization();
      await acme.app.setForScope({
        organizationId,
        scope: PROJECT,
        personalOnly: false,
        config: { pii: { level: "disabled" } },
      });

      await expect(acme.app.turnOnPiiRedaction({ projectId })).resolves.toBe("ESSENTIAL");

      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
    });
  });

  describe("when an API key changes PII", () => {
    /** @scenario "An API key cannot change a financed organization's PII settings" */
    it("refuses a rule and a project's level alike", async () => {
      const acme = await organization();

      await expect(
        acme.save({ config: ESSENTIAL, userId: null, acceptPaidPii: true }),
      ).rejects.toMatchObject(ACCEPTANCE_REQUIRED);
      await expect(
        acme.app.setPiiRedactionLevel({ projectId, level: "ESSENTIAL" }),
      ).rejects.toMatchObject(ACCEPTANCE_REQUIRED);
      await expect(
        acme.app.assertPiiRedactionLevelSettable({ projectId, level: "ESSENTIAL" }),
      ).rejects.toMatchObject(ACCEPTANCE_REQUIRED);

      await expect(acme.storedPii(PROJECT)).resolves.toBeUndefined();
    });
  });

  describe("when staff change its PII model scope", () => {
    /** @scenario "Staff change a financed organization's PII settings without the acceptance" */
    it("stores the fields and keeps paying", async () => {
      const acme = await organization();

      await acme.app.setPiiModelScope({
        organizationId,
        projectId,
        scopeType: "ORGANIZATION",
        personalOnly: false,
        fields: ["customer_name"],
        skipCategories: [],
      });

      await expect(acme.storedPii()).resolves.toMatchObject({ fields: ["customer_name"] });
      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed" });
    });
  });

  describe("when an admin opens the page", () => {
    /** @scenario "The page is told the estimated monthly price of the organization's recent use" */
    it("answers the published price of its recent use, and who can accept it", async () => {
      const acme = await organization({ characters: 60_000_000 });
      const daysCovered = Math.max(
        (nowInstant().epochMilliseconds - acme.monthStart) / 86_400_000,
        1,
      );

      const admin = await acme.financing();
      const project = await acme.app.getSnapshot({ projectId, userId: PROJECT_ADMIN });

      expect(admin).toMatchObject({
        kind: "financed",
        canAccept: true,
        checksNeedPlan: false,
      });
      const estimate = admin?.kind === "financed" ? (admin.estimatedMonthlyNanoUsd ?? 0) : 0;
      // The use started on the first of this month, so it is scaled up to thirty days.
      expect(estimate / USD).toBeCloseTo((30 * 30) / Math.min(daysCovered, 30), 1);
      expect(project.piiModelFinancing).toMatchObject({ kind: "financed", canAccept: false });
    });

    /** @scenario "The page is told when the checks also need a paid plan" */
    it.each([
      { plan: "the free plan", readPlan: async () => ({ free: true }), checksNeedPlan: true },
      { plan: "a paid plan", readPlan: async () => ({ free: false }), checksNeedPlan: false },
      {
        plan: "a plan that cannot be read",
        readPlan: () => Promise.reject(new Error("down")),
        checksNeedPlan: false,
      },
    ])("answers whether the checks need a plan on $plan", async ({ readPlan, checksNeedPlan }) => {
      const acme = await organization({ readPlan });

      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed", checksNeedPlan });
    });

    /** @scenario "The page is told whether the checks need a payer" */
    it.each([
      { flags: "no flag", payerFlags: [], checksNeedPayer: false },
      {
        flags: "the release flag",
        payerFlags: [PII_CHECKS_NEED_PAYER_FLAG],
        checksNeedPayer: true,
      },
      {
        flags: "the release flag and the exemption",
        payerFlags: [PII_CHECKS_NEED_PAYER_FLAG, PII_CHECKS_UNPAID_FLAG],
        checksNeedPayer: false,
      },
    ])("answers whether the checks need a payer with $flags", async (given) => {
      const acme = await organization({ payerFlags: given.payerFlags });
      const { checksNeedPayer } = given;

      await expect(acme.financing()).resolves.toMatchObject({ kind: "financed", checksNeedPayer });
      await acme.app.setPiiModelKeptFree({ organizationId, keptFree: true });
      await expect(acme.financing()).resolves.toEqual({
        kind: "kept_free",
        checksNeedPayer,
        stoppedUntil: null,
      });
    });
  });
});

describe("given organizations LangWatch pays no model for", () => {
  /** @scenario "An organization LangWatch does not pay for is never asked" */
  it.each([
    { name: "a Cloud organization off the free list", freeListed: false, selfHosted: false },
    { name: "a self-hosted install with the flag on", freeListed: true, selfHosted: true },
  ])("saves the PII change of $name", async ({ freeListed, selfHosted }) => {
    const acme = await organization({ freeListed, selfHosted });

    await expect(acme.save({ config: ESSENTIAL })).resolves.toMatchObject({ config: ESSENTIAL });

    await expect(acme.financing()).resolves.toEqual({ kind: "none" });
  });
});

describe("given an organization staff keep free", () => {
  /** @scenario "An organization kept free changes PII without being asked" */
  it("saves the PII change unasked and stays on the model, unpriced", async () => {
    const acme = await organization();
    await expect(acme.app.setPiiModelKeptFree({ organizationId, keptFree: true })).resolves.toEqual(
      { keptFree: true, onFreeList: true },
    );

    await expect(acme.save({ config: ESSENTIAL })).resolves.toMatchObject({ config: ESSENTIAL });
    await expect(acme.save({ config: STRICT, userId: null })).resolves.toMatchObject({
      config: STRICT,
    });
    await acme.sendTrace("span-1");

    await expect(acme.financing()).resolves.toEqual({
      kind: "kept_free",
      checksNeedPayer: false,
      stoppedUntil: null,
    });
    expect(acme.acceptances).toEqual([]);
    expect(acme.priced.map((fact) => fact.priceNanoUsd)).toEqual([0]);
  });

  /** @scenario "The monthly cap still applies to an organization kept free" */
  it("stops past the cap, marks the span and tells operators once", async () => {
    const acme = await organization({ costUsd: 31 });
    await acme.app.setPiiModelKeptFree({ organizationId, keptFree: true });

    await expect(acme.sendSpan("span-1")).resolves.toEqual({
      text: "Maria asked about it.",
      marked: true,
    });
    await acme.sendTrace("span-2");

    expect(acme.model.calls() + acme.presidio.calls()).toBe(0);
    expect(acme.notices).toHaveLength(1);
  });

  /** @scenario "Keeping an organization free undoes an acceptance, and stopping brings it back" */
  it("is unpriced while kept free after an acceptance, and priced once it stops", async () => {
    const acme = await organization();
    await acme.save({ config: ESSENTIAL, acceptPaidPii: true });
    await acme.save({ config: STRICT });

    await acme.app.setPiiModelKeptFree({ organizationId, keptFree: true });
    await acme.sendTrace("span-1");
    await acme.app.setPiiModelKeptFree({ organizationId, keptFree: false });
    await acme.sendTrace("span-2");

    const [free, priced] = acme.priced.map((fact) => fact.priceNanoUsd);
    expect(free).toBe(0);
    expect(priced).toBeGreaterThan(0);
  });
});

describe("given the monthly cap of 30 USD", () => {
  /** @scenario "A financed organization under the cap stays on the model at no price" */
  it("keeps an organization at 29 USD on the model, unpriced", async () => {
    const acme = await organization({ costUsd: 29 });

    await expect(acme.sendTrace("span-1")).resolves.toBe("<redacted by the model>");

    expect(acme.priced.map((fact) => fact.priceNanoUsd)).toEqual([0]);
    expect(acme.notices.filter(({ alert }) => alert === "cap")).toEqual([]);
  });

  /** @scenario "Past the cap the Strict check stops and marks the span" */
  /** @scenario "Operators hear once a month that an organization passed the cap" */
  it("stops past it, marks the spans, counts why and tells operators once", async () => {
    const acme = await organization({ costUsd: 31 });

    await expect(acme.sendSpan("span-1", "Maria, maria@acme.test")).resolves.toEqual({
      text: "Maria, [EMAIL_ADDRESS]",
      marked: true,
    });
    await expect(acme.sendSpan("span-2")).resolves.toMatchObject({ marked: true });

    expect(acme.model.calls() + acme.presidio.calls()).toBe(0);
    const now = nowInstant().epochMilliseconds;
    const outcomes = await acme.app.countPiiRedactionOutcomes({ since: now, until: now + 1 });
    expect(outcomes).toEqual([
      expect.objectContaining({ organizationId, outcome: "financing_capped", batches: 2 }),
    ]);
    expect(acme.notices).toEqual([
      {
        organizationId,
        alert: "cap",
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/),
        month: new Date(acme.monthStart).toISOString().slice(0, 7),
        spentNanoUsd: 31 * USD,
        capNanoUsd: 30 * USD,
      },
    ]);
  });

  /** @scenario "Past the cap logs and metrics are stored with the Essential redaction" */
  it("stores a log and a metric past it without calling anything", async () => {
    const acme = await organization({ costUsd: 31 });
    const log = { body: "Maria, maria@acme.test", attributes: {}, resourceAttributes: {} };
    const metric = { attributes: { note: "Maria" }, resourceAttributes: {} };

    await acme.app.redactLog(log, "ESSENTIAL", projectId);
    await acme.app.redactMetricAttributes(metric, "ESSENTIAL", projectId);

    expect(log.body).toBe("Maria, [EMAIL_ADDRESS]");
    expect(metric.attributes.note).toBe("Maria");
    expect(acme.model.calls() + acme.presidio.calls()).toBe(0);
  });

  /** @scenario "An operator starts a stopped check again" */
  it("keeps the model past it, unpriced and unmarked, once an operator lifted the cap", async () => {
    const acme = await organization({ costUsd: 31, capLifted: true });

    await expect(acme.sendSpan("span-1")).resolves.toEqual({
      text: "<redacted by the model>",
      marked: false,
    });

    expect(acme.priced.map((fact) => fact.priceNanoUsd)).toEqual([0]);
  });

  /** @scenario "Past the cap the Strict check stops and marks the span" */
  /** @scenario "What the cap kept from the model is part of the estimate" */
  it("counts a trace too long for the model as too long, not as kept from it", async () => {
    const acme = await organization({ costUsd: 31 });

    const text = "word ".repeat(2_000);
    await expect(acme.sendSpan("span-1", text)).resolves.toEqual({ text, marked: true });

    const now = nowInstant().epochMilliseconds;
    const outcomes = await acme.app.countPiiRedactionOutcomes({ since: now, until: now + 1 });
    expect(outcomes).toEqual([expect.objectContaining({ outcome: "too_long", batches: 1 })]);
    await expect(acme.financing()).resolves.toMatchObject({ estimatedMonthlyNanoUsd: null });
  });
});
