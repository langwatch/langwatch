/**
 * @vitest-environment node
 * The price of PII checks alone, and the monthly maximum they share, through the whole module.
 * Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import { PII_CHECK_REFUSAL_TEXTS } from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  checksUsing,
  dataPrivacyOverMemory,
  ORGANIZATION_ADMIN,
  OTHER_ORGANIZATION_ADMIN,
} from "../../__tests__/support/data-privacy-over-memory.test-fakes.ts";
import {
  PII_CHECKS_NEED_PAYER_FLAG,
  PII_REDACTION_MODEL_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";

const TEXT = "Reach me at ana@example.com any weekday.";
const ORGANIZATION = { organizationId: "organization-1" };
const PROJECT = { projectId: "project-1" };
const CHECK = { ...PROJECT, text: TEXT, entities: ["email_address"], minThreshold: 0.5 };
const CALL = { ...ORGANIZATION, ...PROJECT, text: TEXT, requestKey: "1" };
const ACCEPT = { ...PROJECT, userId: ORGANIZATION_ADMIN };

const USD = 1_000_000_000;
const PRICE = 20_000;
const MAXIMUM_REACHED = { kind: "not_paid", reason: "monthly_maximum_reached" };
const API_CALLS_ON = [PII_REDACTION_MODEL_FLAG];
const NOW = Date.UTC(2026, 11, 18, 9, 5);
const JANUARY = Date.UTC(2027, 0, 1);

type Organization = Awaited<ReturnType<typeof dataPrivacyOverMemory>>;

const pricesOf = async (org: Organization) =>
  (await org.priced()).map(({ priceNanoUsd }) => priceNanoUsd);

/** What is read once a minute is read again, and what no check waited for has ended. */
async function aMinuteLater() {
  vi.setSystemTime(Date.now() + 61_000);
  await settled();
}

/** Saves this process's counts, as its timer does once a minute. */
async function savedUse(org: Organization) {
  await org.app.findPiiRedactionUsage({ since: NOW, until: NOW + 1 });
}

async function settled() {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
}

/** Stores a Strict organization rule, and masks one trace under it. */
async function maskTrace(org: Organization) {
  await org.app.setForScope({
    ...ORGANIZATION,
    scope: { scopeType: "ORGANIZATION", scopeId: ORGANIZATION.organizationId },
    personalOnly: false,
    config: { pii: { level: "strict" } },
  });
  const span: OtlpSpan = {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: TEXT } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
  await org.app.redactSpan({
    span,
    resource: null,
    piiRedactionLevel: "STRICT",
    tenantId: PROJECT.projectId,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given an organization on a paid plan with no accepted price", () => {
  describe("when an organization admin accepts the price for checks", () => {
    /** @scenario "Accepting the price for checks leaves traces as they were" */
    it("charges the evaluator, the guardrail and the API call, and no trace", async () => {
      const org = await dataPrivacyOverMemory({ flags: API_CALLS_ON });

      await org.app.acceptPiiChecksPrice(ACCEPT);
      await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toEqual({
        terms: { kind: "charged", by: "checks_price", since: NOW },
        monthlyMaximumNanoUsd: 100 * USD,
        usedNanoUsd: 0,
        pausedUntil: null,
      });
      await org.app.evaluatePiiOnModel(CHECK);
      await org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true });
      await org.app.detectPii(CALL);
      await maskTrace(org);

      await expect(pricesOf(org)).resolves.toEqual([PRICE, PRICE, PRICE]);
      expect(org.acceptances.organizationAcceptedAt).toBeNull();
    });
  });

  describe("when another admin accepts it later", () => {
    /** @scenario "The acceptance for checks is kept once" */
    it("answers the first moment and keeps the first admin", async () => {
      const org = await dataPrivacyOverMemory();
      await org.app.acceptPiiChecksPrice(ACCEPT);

      await aMinuteLater();

      await org.app.acceptPiiChecksPrice({ ...ACCEPT, userId: OTHER_ORGANIZATION_ADMIN });
      await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
        terms: { by: "checks_price", since: NOW },
      });
      expect(org.checksAcceptedBy).toEqual([ORGANIZATION_ADMIN]);
    });
  });

  describe("when an API key or a member who does not manage it accepts", () => {
    /** @scenario "Only an organization admin accepts the price for checks" */
    it.each([
      { name: "an API key", userId: null, accepted: false },
      { name: "a member", userId: "user-member", accepted: false },
      { name: "an API key, already accepted", userId: null, accepted: true },
      { name: "a member, already accepted", userId: "user-member", accepted: true },
    ])("refuses $name and saves nothing", async ({ userId, accepted }) => {
      const org = await dataPrivacyOverMemory();
      if (accepted) org.acceptances.checksAcceptedAt = 5;

      await expect(org.app.acceptPiiChecksPrice({ ...PROJECT, userId })).rejects.toMatchObject({
        code: "pii_checks_price_admin_only",
        httpStatus: 403,
      });
      expect(org.acceptances.checksAcceptedAt).toBe(accepted ? 5 : null);
    });
  });

  describe("when no bill can charge it", () => {
    /** @scenario "An acceptance no bill can charge is refused" */
    it.each([
      {
        name: "billing says so",
        chargeability: async () => "not_chargeable" as const,
        code: "pii_financing_not_chargeable",
      },
      {
        name: "billing cannot be read",
        chargeability: () => Promise.reject(new Error("billing is down")),
        code: "hosted_service_unavailable",
      },
    ])("refuses the acceptance when $name, and saves nothing", async ({ chargeability, code }) => {
      const org = await dataPrivacyOverMemory({ chargeability });

      await expect(org.app.acceptPiiChecksPrice(ACCEPT)).rejects.toMatchObject({ code });
      expect(org.acceptances.checksAcceptedAt).toBeNull();
    });
  });
});

describe("given an organization on the free plan", () => {
  /** @scenario "The free plan cannot accept the price for checks" */
  it("refuses its acceptance and saves nothing", async () => {
    const org = await dataPrivacyOverMemory({ paid: false });

    await expect(org.app.acceptPiiChecksPrice(ACCEPT)).rejects.toMatchObject({
      code: "pii_model_plan_required",
    });
    expect(org.acceptances.checksAcceptedAt).toBeNull();
  });
});

describe("given an organization whose traces LangWatch pays for", () => {
  /** @scenario "The price for checks is accepted for an organization whose traces LangWatch pays for" */
  it("prices its checks and keeps its traces unpriced once an admin accepts", async () => {
    const org = await dataPrivacyOverMemory({ freeListed: true, flags: API_CALLS_ON });

    await org.app.acceptPiiChecksPrice(ACCEPT);
    await org.app.evaluatePiiOnModel(CHECK);
    await org.app.detectPii(CALL);
    await maskTrace(org);

    await expect(pricesOf(org)).resolves.toEqual([PRICE, PRICE, 0]);
  });
});

describe("given such an organization whose trace use cannot be read", () => {
  /** @scenario "Checks with an accepted price do not depend on who pays for traces" */
  it("prices its evaluator once an admin accepted the price for checks", async () => {
    const org = await dataPrivacyOverMemory({ freeListed: true });
    await org.app.acceptPiiChecksPrice(ACCEPT);
    vi.spyOn(org.outcomes, "findModelDays").mockRejectedValue(new Error("the store is down"));

    await org.app.evaluatePiiOnModel(CHECK);

    await expect(pricesOf(org)).resolves.toEqual([PRICE]);
  });
});

describe("given an organization whose admin accepted the price for the whole organization", () => {
  /** @scenario "An acceptance for the whole organization covers checks" */
  it("is charged for checks from that date", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true });

    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      terms: { kind: "charged", by: "organization_price", since: 1_000 },
    });
  });
});

describe("given an organization whose checks reached 100 USD this month", () => {
  /** @scenario "Every check pauses at the maximum" */
  it("runs no evaluator, guardrail or API call, and prices nothing", async () => {
    const org = await dataPrivacyOverMemory({
      accepted: true,
      checksUsedUsd: 60,
      guardrailsUsedUsd: 40,
      flags: API_CALLS_ON,
    });

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);
    await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true })).resolves.toEqual(
      MAXIMUM_REACHED,
    );
    await expect(org.app.detectPii(CALL)).rejects.toMatchObject({
      code: "pii_checks_not_paid",
      httpStatus: 402,
      message: PII_CHECK_REFUSAL_TEXTS.monthly_maximum_reached,
      meta: { reason: "monthly_maximum_reached" },
    });
    await expect(org.app.getPiiEvaluationAccess(PROJECT)).resolves.toEqual(MAXIMUM_REACHED);

    expect(org.modelCalls()).toEqual([]);
    await expect(org.priced()).resolves.toEqual([]);
    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      usedNanoUsd: 100 * USD,
      pausedUntil: JANUARY,
    });
  });

  /** @scenario "The maximum holds whoever pays" */
  it.each([
    { name: "accepted no price", freeListed: false },
    { name: "has its traces paid by LangWatch", freeListed: true },
  ])("pauses one that $name", async ({ freeListed }) => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 100, freeListed });

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);
  });

  /** @scenario "The maximum holds whoever pays" */
  it("refuses a paid-only API call with the maximum, not with credits to buy", async () => {
    const org = await dataPrivacyOverMemory({
      accepted: true,
      checksUsedUsd: 100,
      flags: API_CALLS_ON,
    });

    await expect(org.app.redactPii({ ...CALL, paidOnly: true })).rejects.toMatchObject({
      code: "pii_checks_not_paid",
      meta: { reason: "monthly_maximum_reached" },
    });
    expect(org.modelCalls()).toEqual([]);
  });

  /** @scenario "Checks run again in the next month" */
  it("runs its checks again once January starts", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true, checksUsedUsd: 100 });
    vi.setSystemTime(JANUARY - 1);
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);

    await aMinuteLater();

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
  });

  /** @scenario "Checks run again in the next month" */
  it("runs them in the first second of January, before the minute is over", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true, checksUsedUsd: 100 });
    vi.setSystemTime(JANUARY - 1);
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);

    vi.setSystemTime(JANUARY);

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
  });

  /** @scenario "A use read across the turn of the month belongs to the month it was asked for" */
  it("tells of December's pause when the read ends in January", async () => {
    vi.setSystemTime(JANUARY - 1);
    const org = await dataPrivacyOverMemory({
      accepted: true,
      checksUsedUsd: 100,
      usageRead: async () => void vi.setSystemTime(JANUARY),
    });

    await org.app.evaluatePiiOnModel(CHECK);
    await settled();
    vi.setSystemTime(JANUARY - 1);

    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      pausedUntil: JANUARY,
    });
    expect(org.checksNotices).toMatchObject([{ alert: "maximum", month: "2026-12" }]);
    await expect(org.checksNoticed()).resolves.toMatchObject([
      { month: "2026-12", resumesAt: JANUARY },
    ]);
  });

  /** @scenario "Staff change the maximum" */
  it("runs its checks at once when staff raise it, and pauses them when staff take it away", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true, checksUsedUsd: 100 });
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);

    await expect(
      org.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "maximum", monthlyMaximumUsd: 250 }),
    ).resolves.toMatchObject({ monthlyMaximumNanoUsd: 250 * USD, pausedUntil: null });
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });

    await expect(
      org.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "none" }),
    ).resolves.toMatchObject({ monthlyMaximumNanoUsd: 100 * USD, pausedUntil: JANUARY });
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);
  });
});

describe("given an organization whose maximum is the price of one check", () => {
  /** @scenario "Every kind of check counts towards the maximum" */
  it.each([
    { name: "evaluator", run: (org: Organization) => org.app.evaluatePiiOnModel(CHECK) },
    {
      name: "guardrail",
      run: (org: Organization) => org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true }),
    },
    { name: "/v1/pii detect call", run: (org: Organization) => org.app.detectPii(CALL) },
    { name: "/v1/pii redact call", run: (org: Organization) => org.app.redactPii(CALL) },
  ])("pauses the next check after one $name", async ({ run }) => {
    const org = await dataPrivacyOverMemory({ accepted: true, flags: API_CALLS_ON });
    await org.app.setPiiCheckTerms({
      ...ORGANIZATION,
      kind: "maximum",
      monthlyMaximumUsd: PRICE / USD,
    });

    await run(org);
    await savedUse(org);
    await aMinuteLater();

    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      usedNanoUsd: PRICE,
      pausedUntil: JANUARY,
    });
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);
  });
});

describe("given an evaluator whose text was checked a moment ago", () => {
  /** @scenario "A repeated check counts again" */
  it("counts what is billed, one price for each check", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true });

    await org.app.evaluatePiiOnModel(CHECK);
    await org.app.evaluatePiiOnModel(CHECK);
    await savedUse(org);

    await expect(pricesOf(org)).resolves.toEqual([PRICE, PRICE]);
    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      usedNanoUsd: 2 * PRICE,
    });
  });
});

describe("given an organization whose traces alone used 100 USD", () => {
  /** @scenario "Traces do not count and do not pause" */
  it("runs its evaluator and counts no use of checks", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true, tracesUsedUsd: 100 });

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({ usedNanoUsd: 0 });
  });
});

describe("given an organization whose use or terms cannot be read", () => {
  const down = () => Promise.reject(new Error("the store is down"));

  /** @scenario "A check runs when this month's use cannot be read" */
  it.each([
    { name: "use", failing: { usageRead: down } },
    { name: "terms", failing: { acceptancesRead: down } },
  ])("runs the evaluator when its $name cannot be read", async ({ failing }) => {
    const org = await dataPrivacyOverMemory({ accepted: true, checksUsedUsd: 100, ...failing });

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
    await expect(pricesOf(org)).resolves.toEqual([PRICE]);
  });

  /** @scenario "Terms that cannot be read are refused by name" */
  it("refuses to answer its terms when they cannot be read", async () => {
    const org = await dataPrivacyOverMemory({ acceptancesRead: down });

    await expect(org.app.getPiiCheckTerms(PROJECT)).rejects.toMatchObject({
      code: "pii_check_terms_unread",
    });
  });

  /** @scenario "An acceptance that was saved is never answered as refused" */
  it("answers a saved acceptance as accepted when the terms fail right after", async () => {
    const reads = { count: 0 };
    const org = await dataPrivacyOverMemory({
      acceptancesRead: async () => {
        reads.count += 1;
        if (reads.count > 1) await down();
      },
    });

    await expect(org.app.acceptPiiChecksPrice(ACCEPT)).resolves.toBeUndefined();
    expect(org.checksAcceptedBy).toEqual([ORGANIZATION_ADMIN]);
  });

  /** @scenario "A check runs when this month's use cannot be read" */
  it("answers its terms with the use unknown, and not paused", async () => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 100, usageRead: down });

    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      usedNanoUsd: null,
      pausedUntil: null,
    });
  });
});

describe("given an organization whose terms cannot be read, and with no price for all of it", () => {
  const FLAGS = [PII_REDACTION_MODEL_FLAG, PII_CHECKS_NEED_PAYER_FLAG];

  /** @scenario "Checks that may be free run at no price when their terms cannot be read" */
  it.each([
    {
      name: "staff keep its checks free",
      agree: (org: Organization) =>
        org.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "kept_free", monthlyMaximumUsd: 5 }),
    },
    {
      name: "an admin accepted the price for checks",
      agree: (org: Organization) => org.app.acceptPiiChecksPrice(ACCEPT),
    },
  ])("runs the guardrail and the API call at price zero when $name", async ({ agree }) => {
    let isDown = false;
    const org = await dataPrivacyOverMemory({
      flags: FLAGS,
      acceptancesRead: async () => {
        if (isDown) throw new Error("the store is down");
      },
    });
    await agree(org);
    isDown = true;

    await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail: true })).resolves.toMatchObject({
      kind: "answered",
      priceUsd: 0,
    });
    await expect(org.app.detectPii(CALL)).resolves.toMatchObject({ usage: { costUsd: 0 } });
    await expect(pricesOf(org)).resolves.toEqual([0, 0]);
  });
});

describe("given a self-hosted install with an Enterprise licence", () => {
  /** @scenario "Self-hosted has no maximum" */
  it("is licensed whatever is asked, saves nothing and pauses nothing", async () => {
    const org = await dataPrivacyOverMemory({ selfHosted: true, checksUsedUsd: 100 });
    const licensed = {
      terms: { kind: "licensed" },
      monthlyMaximumNanoUsd: null,
      usedNanoUsd: null,
      pausedUntil: null,
    };

    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toEqual(licensed);
    await org.app.acceptPiiChecksPrice(ACCEPT);
    await expect(
      org.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "maximum", monthlyMaximumUsd: 1 }),
    ).resolves.toEqual(licensed);
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ kind: "answered" });
    expect(org.acceptances.checksAcceptedAt).toBeNull();
  });
});

describe("given staff keep an organization's checks free up to 2.35 USD", () => {
  const KEEP_FREE = { ...ORGANIZATION, kind: "kept_free", monthlyMaximumUsd: 2.35 } as const;

  /** @scenario "Checks kept free run at no price up to their amount" */
  it.each([
    { plan: "a paid plan", paid: true },
    { plan: "the free plan", paid: false },
  ])("answers its evaluator and API call at price zero on $plan", async ({ paid }) => {
    const org = await dataPrivacyOverMemory({ paid, checksUsedUsd: 2, flags: API_CALLS_ON });
    await org.app.setPiiCheckTerms(KEEP_FREE);

    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toMatchObject({ priceUsd: 0 });
    await expect(org.app.detectPii(CALL)).resolves.toMatchObject({ usage: { costUsd: 0 } });

    await expect(pricesOf(org)).resolves.toEqual([0, 0]);
  });

  /** @scenario "Checks kept free run at no price up to their amount" */
  it("pauses them at that amount", async () => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 2.35 });

    await expect(org.app.setPiiCheckTerms(KEEP_FREE)).resolves.toEqual({
      terms: { kind: "kept_free" },
      monthlyMaximumNanoUsd: 2_350_000_000,
      usedNanoUsd: 2_350_000_000,
      pausedUntil: JANUARY,
    });
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);
  });

  /** @scenario "An acceptance ends the free checks" */
  it.each([
    {
      price: "checks alone",
      accept: (org: Organization) => org.app.acceptPiiChecksPrice(ACCEPT),
    },
    {
      price: "the whole organization",
      accept: (org: Organization) =>
        org.app.acceptPiiRedactionModel({ ...ORGANIZATION, userId: ORGANIZATION_ADMIN }),
    },
  ])("runs a paused check at once after the price for $price is accepted", async ({ accept }) => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 2.35 });
    await org.app.setPiiCheckTerms(KEEP_FREE);
    await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);

    await accept(org);
    await org.app.evaluatePiiOnModel(CHECK);

    await expect(pricesOf(org)).resolves.toEqual([PRICE]);
  });

  /** @scenario "An acceptance ends the free checks" */
  it("prices them after an acceptance, and refuses to keep them free again", async () => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 2.35 });
    await org.app.setPiiCheckTerms(KEEP_FREE);

    await org.app.acceptPiiChecksPrice(ACCEPT);
    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      terms: { kind: "charged" },
      monthlyMaximumNanoUsd: 100 * USD,
      pausedUntil: null,
    });
    await org.app.evaluatePiiOnModel(CHECK);

    await expect(pricesOf(org)).resolves.toEqual([PRICE]);
    await expect(org.app.setPiiCheckTerms(KEEP_FREE)).rejects.toMatchObject({
      code: "pii_checks_price_already_accepted",
      httpStatus: 409,
    });
  });
});

describe("given an organization whose checks near their maximum", () => {
  const useMore = (org: Organization, usd: number) =>
    org.outcomes.addTallies([checksUsing({ ...ORGANIZATION, usd, use: "evaluator" })]);

  /** @scenario "One warning at 80 percent and one message at the maximum" */
  it("tells its admins and operators once at 80 percent and once when they pause", async () => {
    const org = await dataPrivacyOverMemory({
      accepted: true,
      checksUsedUsd: 40,
      guardrailsUsedUsd: 40,
    });

    for (let check = 0; check < 2; check++) {
      await org.app.evaluatePiiOnModel(CHECK);
      await aMinuteLater();
    }
    await useMore(org, 20);
    for (let check = 0; check < 2; check++) {
      await expect(org.app.evaluatePiiOnModel(CHECK)).resolves.toEqual(MAXIMUM_REACHED);
      await aMinuteLater();
    }

    expect(org.checksNotices).toEqual([
      {
        ...ORGANIZATION,
        alert: "warning",
        at: "2026-12-18T09:05Z",
        month: "2026-12",
        usedNanoUsd: 80 * USD,
        maximumNanoUsd: 100 * USD,
        guardrails: true,
      },
      expect.objectContaining({ alert: "maximum", usedNanoUsd: 100 * USD, guardrails: true }),
    ]);
    await expect(org.checksNoticed()).resolves.toMatchObject([
      { alert: "warning", charged: true, guardrails: true, resumesAt: JANUARY },
      { alert: "maximum", charged: true, guardrails: true, resumesAt: JANUARY },
    ]);
  });

  /** @scenario "A notice that could not be sent is tried again" */
  it("sends the notice again a minute after it failed, and records one fact", async () => {
    const answers = [false, true];
    const org = await dataPrivacyOverMemory({
      checksUsedUsd: 80,
      sendChecksNotice: async () => answers.shift() ?? true,
    });

    for (let check = 0; check < 3; check++) {
      await org.app.evaluatePiiOnModel(CHECK);
      await aMinuteLater();
    }

    expect(org.checksNotices.map(({ alert }) => alert)).toEqual(["warning", "warning"]);
    await expect(org.checksNoticed()).resolves.toHaveLength(1);
  });

  /** @scenario "A new maximum has warnings of its own" */
  it("warns again at 80 percent of a maximum staff set", async () => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 80 });
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();
    await org.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "maximum", monthlyMaximumUsd: 250 });
    await org.app.evaluatePiiOnModel(CHECK);
    await aMinuteLater();
    expect(org.checksNotices).toHaveLength(1);

    await useMore(org, 120);
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();

    expect(org.checksNotices).toMatchObject([
      { alert: "warning", maximumNanoUsd: 100 * USD },
      { alert: "warning", maximumNanoUsd: 250 * USD, usedNanoUsd: 200 * USD },
    ]);
    await expect(org.checksNoticed()).resolves.toHaveLength(2);
  });
});

describe("given an organization told that its free checks paused", () => {
  const KEEP_FREE = { ...ORGANIZATION, kind: "kept_free", monthlyMaximumUsd: 2.35 } as const;
  const ACCEPT_ALL = { ...ORGANIZATION, userId: ORGANIZATION_ADMIN };
  const alertsOf = (org: Organization) =>
    org.checksNotices.map(({ alert, maximumNanoUsd }) => [alert, maximumNanoUsd / USD]);

  /** Checks once more, after more use, and lets its notices go out. */
  async function checkAfterUsing(org: Organization, usd: number) {
    await org.outcomes.addTallies([checksUsing({ ...ORGANIZATION, usd, use: "evaluator" })]);
    await aMinuteLater();
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();
  }

  /** @scenario "The price for the whole organization gives the maximum notices of its own" */
  it.each([
    {
      way: "the price alone",
      freeListed: false,
      accept: (org: Organization) => org.app.acceptPiiRedactionModel(ACCEPT_ALL),
    },
    {
      way: "the price alone, while LangWatch pays for its traces",
      freeListed: true,
      accept: (org: Organization) => org.app.acceptPiiRedactionModel(ACCEPT_ALL),
    },
    {
      way: "a rule saved with it, while LangWatch pays for its traces",
      freeListed: true,
      accept: (org: Organization) =>
        org.app.setOrganizationScopeRule({
          ...ACCEPT_ALL,
          scope: { scopeType: "ORGANIZATION", scopeId: ORGANIZATION.organizationId },
          personalOnly: false,
          config: { pii: { level: "strict" } },
          acceptPaidPii: true,
        }),
    },
  ])("warns and tells again at 100 USD after an admin accepted $way", async (example) => {
    const org = await dataPrivacyOverMemory({
      checksUsedUsd: 2.35,
      freeListed: example.freeListed,
    });
    await org.app.setPiiCheckTerms(KEEP_FREE);
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();

    await example.accept(org);
    await checkAfterUsing(org, 80);
    await checkAfterUsing(org, 20);

    expect(alertsOf(org)).toEqual([
      ["maximum", 2.35],
      ["warning", 100],
      ["maximum", 100],
    ]);
  });

  /** @scenario "A price accepted at the same maximum gives notices of its own" */
  it("tells the admins and operators again once checks kept free at 100 USD are paid for", async () => {
    const org = await dataPrivacyOverMemory({ checksUsedUsd: 80 });
    await org.app.setPiiCheckTerms({ ...KEEP_FREE, monthlyMaximumUsd: 100 });
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();

    await org.app.acceptPiiRedactionModel(ACCEPT_ALL);
    await checkAfterUsing(org, 1);

    expect(alertsOf(org)).toEqual([
      ["warning", 100],
      ["warning", 100],
    ]);
    await expect(org.checksNoticed()).resolves.toMatchObject([
      { alert: "warning", charged: false },
      { alert: "warning", charged: true },
    ]);
  });

  /** @scenario "The price for the whole organization gives the maximum notices of its own" */
  it("says nothing again when checks already paid for get a price of their own", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true, checksUsedUsd: 80 });
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();

    await org.app.acceptPiiChecksPrice(ACCEPT);
    await checkAfterUsing(org, 1);

    expect(alertsOf(org)).toEqual([["warning", 100]]);
  });

  /** @scenario "The price for the whole organization gives the maximum notices of its own" */
  it("says nothing twice when the price is accepted again", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true, checksUsedUsd: 80 });
    await org.app.evaluatePiiOnModel(CHECK);
    await settled();

    await org.app.acceptPiiRedactionModel(ACCEPT_ALL);
    await checkAfterUsing(org, 1);

    expect(alertsOf(org)).toEqual([["warning", 100]]);
  });
});

describe("when it is asked whether a project's checks may stay on", () => {
  /** @scenario "Whether a project's PII checks may stay on" */
  it("is yes for either price, for a staff charge and for kept free, and no otherwise", async () => {
    const neither = await dataPrivacyOverMemory({ freeListed: true });
    await expect(neither.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(false);

    const organizationWide = await dataPrivacyOverMemory({ accepted: true });
    await expect(organizationWide.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(true);

    const checksOnly = await dataPrivacyOverMemory();
    await checksOnly.app.acceptPiiChecksPrice(ACCEPT);
    await expect(checksOnly.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(true);

    const staffCharged = await dataPrivacyOverMemory();
    await staffCharged.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "charged" });
    await expect(staffCharged.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(true);

    const keptFree = await dataPrivacyOverMemory();
    await keptFree.app.setPiiCheckTerms({
      ...ORGANIZATION,
      kind: "kept_free",
      monthlyMaximumUsd: 2.35,
    });
    await expect(keptFree.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(true);
  });

  /** @scenario "Whether a project's PII checks may stay on" */
  it("fails when the terms cannot be read, instead of answering no", async () => {
    const org = await dataPrivacyOverMemory({
      acceptancesRead: () => Promise.reject(new Error("the store is down")),
    });

    await expect(org.app.isPiiCheckLeftOn(PROJECT)).rejects.toThrow("the store is down");
  });
});
