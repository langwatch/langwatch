/**
 * @vitest-environment node
 * PII checks charged by LangWatch staff with no admin's yes, through the whole module.
 * Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dataPrivacyOverMemory,
  ORGANIZATION_ADMIN,
} from "../../__tests__/support/data-privacy-over-memory.test-fakes.ts";

const ORGANIZATION = { organizationId: "organization-1" };
const PROJECT = { projectId: "project-1" };
const CHECK = {
  ...PROJECT,
  text: "Reach me at ana@example.com any weekday.",
  entities: ["email_address"],
  minThreshold: 0.5,
};
const ACCEPT = { ...PROJECT, userId: ORGANIZATION_ADMIN };
const CHARGE = { ...ORGANIZATION, kind: "charged" } as const;
const KEEP_FREE = { ...ORGANIZATION, kind: "kept_free", monthlyMaximumUsd: 2.35 } as const;
const NONE = { ...ORGANIZATION, kind: "none" } as const;

const USD = 1_000_000_000;
const PRICE = 20_000;
const NOW = Date.UTC(2026, 11, 27, 6, 30);
const LATER = NOW + 86_400_000;

type Organization = Awaited<ReturnType<typeof dataPrivacyOverMemory>>;

const pricesOf = async (org: Organization) =>
  (await org.priced()).map(({ priceNanoUsd }) => priceNanoUsd);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given an organization on a paid plan whose admins accepted no price", () => {
  /** @scenario "Staff charge the checks of an organization whose admins accepted nothing" */
  it.each([
    { name: "the default maximum", amount: {}, maximumUsd: 100 },
    { name: "a maximum of 25 USD", amount: { monthlyMaximumUsd: 25 }, maximumUsd: 25 },
  ])("prices its checks from now on, with $name", async ({ amount, maximumUsd }) => {
    const org = await dataPrivacyOverMemory();

    await expect(org.app.setPiiCheckTerms({ ...CHARGE, ...amount })).resolves.toEqual({
      terms: { kind: "charged", by: "staff", since: NOW },
      monthlyMaximumNanoUsd: maximumUsd * USD,
      usedNanoUsd: 0,
      pausedUntil: null,
    });
    await org.app.evaluatePiiOnModel(CHECK);

    await expect(pricesOf(org)).resolves.toEqual([PRICE]);
    await expect(org.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(true);
    expect(org.acceptances.organizationAcceptedAt).toBeNull();
    expect(org.checksAcceptedBy).toEqual([]);
  });

  /** @scenario "Staff charge the checks of an organization whose admins accepted nothing" */
  it("keeps the first moment when the charge is set again or its maximum changes", async () => {
    const org = await dataPrivacyOverMemory();
    await org.app.setPiiCheckTerms(CHARGE);
    vi.setSystemTime(LATER);

    await org.app.setPiiCheckTerms({ ...CHARGE, monthlyMaximumUsd: 25 });

    await expect(
      org.app.setPiiCheckTerms({ ...ORGANIZATION, kind: "maximum", monthlyMaximumUsd: 50 }),
    ).resolves.toMatchObject({
      terms: { kind: "charged", by: "staff", since: NOW },
      monthlyMaximumNanoUsd: 50 * USD,
    });
  });

  /** @scenario "Staff cannot charge checks nobody could bill" */
  it.each([
    {
      name: "it is on the free plan",
      organization: { paid: false },
      code: "pii_model_plan_required",
    },
    {
      name: "neither its bill nor credits can be charged",
      organization: { chargeability: async () => "not_chargeable" as const },
      code: "pii_financing_not_chargeable",
    },
    {
      name: "its bill cannot be read",
      organization: { chargeability: async () => "unknown" as const },
      code: "hosted_service_unavailable",
    },
  ])("refuses the charge when $name, and changes nothing", async ({ organization, code }) => {
    const org = await dataPrivacyOverMemory(organization);
    await org.app.setPiiCheckTerms(KEEP_FREE);

    await expect(org.app.setPiiCheckTerms(CHARGE)).rejects.toMatchObject({ code });

    expect(org.acceptances.checksAcceptedAt).toBeNull();
    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      terms: { kind: "kept_free" },
      monthlyMaximumNanoUsd: 2.35 * USD,
    });
  });

  /** @scenario "Staff cannot charge checks nobody could bill" */
  it("tells operators about an admin's refused acceptance, never about a refused staff charge", async () => {
    const org = await dataPrivacyOverMemory({ chargeability: async () => "not_chargeable" });
    const refused = { code: "pii_financing_not_chargeable" };

    await expect(org.app.setPiiCheckTerms(CHARGE)).rejects.toMatchObject(refused);
    expect(org.notChargeable).toEqual([]);

    await expect(org.app.acceptPiiChecksPrice(ACCEPT)).rejects.toMatchObject(refused);
    expect(org.notChargeable).toEqual([ORGANIZATION.organizationId]);
  });
});

describe("given a store that fails while staff change who pays", () => {
  const CHARGE_25 = { ...CHARGE, monthlyMaximumUsd: 25 };
  const FREE = { terms: { kind: "kept_free" }, monthlyMaximumNanoUsd: 2.35 * USD };
  const CHARGED = { terms: { kind: "charged", by: "staff" }, monthlyMaximumNanoUsd: 25 * USD };

  /** @scenario "A change of who pays that stops halfway leaves whole terms" */
  it.each([
    { from: KEEP_FREE, to: CHARGE_25, write: 1, left: FREE, since: LATER },
    { from: KEEP_FREE, to: CHARGE_25, write: 2, left: FREE, since: LATER },
    { from: CHARGE_25, to: KEEP_FREE, write: 1, left: CHARGED },
    { from: CHARGE_25, to: KEEP_FREE, write: 2, left: CHARGED },
    { from: CHARGE_25, to: KEEP_FREE, write: 3, left: FREE },
  ])(
    "from $from.kind to $to.kind, stopped at write $write, leaves $left.terms.kind",
    async ({ from, to, write, left, since }) => {
      let writesLeft = Infinity;
      const org = await dataPrivacyOverMemory({
        checkTermsWrite: async () => {
          writesLeft -= 1;
          if (writesLeft < 0) throw new Error("the store is down");
        },
      });
      await org.app.setPiiCheckTerms(from);

      writesLeft = write - 1;
      await expect(org.app.setPiiCheckTerms(to)).rejects.toThrow("the store is down");
      writesLeft = Infinity;
      vi.setSystemTime(LATER);

      await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject(left);
      await expect(org.app.setPiiCheckTerms(to)).resolves.toMatchObject({
        terms: since === undefined ? { kind: to.kind } : { kind: to.kind, since },
        monthlyMaximumNanoUsd: to.monthlyMaximumUsd * USD,
      });
    },
  );

  /** @scenario "A charge that started is answered, not failed" */
  it("answers the charge when only clearing the free amount fails", async () => {
    let writesLeft = Infinity;
    const org = await dataPrivacyOverMemory({
      checkTermsWrite: async () => {
        writesLeft -= 1;
        if (writesLeft < 0) throw new Error("the store is down");
      },
    });
    await org.app.setPiiCheckTerms(KEEP_FREE);

    writesLeft = 2;
    await expect(org.app.setPiiCheckTerms(CHARGE_25)).resolves.toMatchObject(CHARGED);
    writesLeft = Infinity;

    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject(CHARGED);
    await expect(org.app.setPiiCheckTerms(NONE)).resolves.toMatchObject({
      terms: { kind: "not_accepted" },
      monthlyMaximumNanoUsd: 100 * USD,
    });
  });

  /** @scenario "A charge that started is answered, not failed" */
  it("answers the charge when the store fails right after it is recorded", async () => {
    let writes = 0;
    const failOnceCharged = async () => {
      if (writes >= 2) throw new Error("the store is down");
    };
    const org = await dataPrivacyOverMemory({
      acceptancesRead: failOnceCharged,
      checkTermsWrite: async () => {
        await failOnceCharged();
        writes += 1;
      },
    });

    await expect(org.app.setPiiCheckTerms(CHARGE_25)).resolves.toEqual({
      terms: { kind: "charged", by: "staff", since: NOW },
      monthlyMaximumNanoUsd: 25 * USD,
      usedNanoUsd: null,
      pausedUntil: null,
    });
    expect(org.acceptances.checksAcceptedAt).toBe(NOW);
  });
});

describe("given an organization whose checks staff charge", () => {
  /** @scenario "Staff take their charge away" */
  it("is no longer charged, and a new charge starts from its own moment", async () => {
    const org = await dataPrivacyOverMemory();
    await org.app.setPiiCheckTerms({ ...CHARGE, monthlyMaximumUsd: 25 });

    await expect(org.app.setPiiCheckTerms(NONE)).resolves.toMatchObject({
      terms: { kind: "not_accepted" },
      monthlyMaximumNanoUsd: 100 * USD,
    });
    await expect(org.app.isPiiCheckLeftOn(PROJECT)).resolves.toBe(false);

    vi.setSystemTime(LATER);
    await expect(org.app.setPiiCheckTerms(CHARGE)).resolves.toMatchObject({
      terms: { by: "staff", since: LATER },
    });
  });

  /** @scenario "Staff take their charge away" */
  it("runs its checks at price zero once staff keep them free instead", async () => {
    const org = await dataPrivacyOverMemory();
    await org.app.setPiiCheckTerms(CHARGE);

    await expect(org.app.setPiiCheckTerms(KEEP_FREE)).resolves.toMatchObject({
      terms: { kind: "kept_free" },
    });
    await org.app.evaluatePiiOnModel(CHECK);

    await expect(pricesOf(org)).resolves.toEqual([0]);
  });

  /** @scenario "An admin's yes takes a staff charge over" */
  it("keeps the date, and can no longer be taken away, once an admin accepts", async () => {
    const org = await dataPrivacyOverMemory();
    await org.app.setPiiCheckTerms(CHARGE);
    vi.setSystemTime(LATER);

    await org.app.acceptPiiChecksPrice(ACCEPT);
    await expect(org.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      terms: { kind: "charged", by: "checks_price", since: NOW },
    });
    expect(org.checksAcceptedBy).toEqual([ORGANIZATION_ADMIN]);

    await expect(org.app.setPiiCheckTerms(NONE)).resolves.toMatchObject({
      terms: { kind: "charged", by: "checks_price", since: NOW },
    });
    await expect(org.app.setPiiCheckTerms(KEEP_FREE)).rejects.toMatchObject({
      code: "pii_checks_price_already_accepted",
    });
  });
});

describe("given a staff charge and an admin who then accepted the price for the whole organization", () => {
  /** @scenario "An admin's yes takes a staff charge over" */
  it("keeps the staff charge's date when staff set the terms to none", async () => {
    const org = await dataPrivacyOverMemory();
    await org.app.setPiiCheckTerms(CHARGE);
    vi.setSystemTime(LATER);
    await org.app.acceptPiiRedactionModel({ ...ORGANIZATION, userId: ORGANIZATION_ADMIN });

    await expect(org.app.setPiiCheckTerms(NONE)).resolves.toMatchObject({
      terms: { kind: "charged", since: NOW },
    });
  });
});

describe("given an organization whose admin accepted a price", () => {
  /** @scenario "A staff charge adds nothing to an admin's yes" */
  it("sets the maximum alone and records no charge", async () => {
    const org = await dataPrivacyOverMemory({ accepted: true });

    await expect(
      org.app.setPiiCheckTerms({ ...CHARGE, monthlyMaximumUsd: 25 }),
    ).resolves.toMatchObject({
      terms: { kind: "charged", by: "organization_price", since: 1_000 },
      monthlyMaximumNanoUsd: 25 * USD,
    });
    expect(org.acceptances.checksAcceptedAt).toBeNull();
  });
});
