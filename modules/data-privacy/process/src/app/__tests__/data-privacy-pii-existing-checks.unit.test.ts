/**
 * @vitest-environment node
 * Whether an organization ran PII checks before they needed a payer, through the whole module.
 * Spec: modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { PII_CHECKS_PAYER_SINCE } from "@langwatch/data-privacy-contract";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";

const PROJECT = { projectId: "project-1" };
const START = Temporal.Instant.from(PII_CHECKS_PAYER_SINCE);
const DAY_BEFORE = START.subtract({ hours: 1 }).toString();
const CHECK = {
  ...PROJECT,
  text: "Reach me at ana@example.com any weekday.",
  entities: ["email_address"],
  minThreshold: 0.5,
};

const setNow = (moment: typeof START) => vi.setSystemTime(moment.epochMilliseconds);

// Each organization is asked once the price started, unless the case says otherwise.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setNow(START.add({ hours: 12 }));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("given an organization that is asked whether it ran PII checks before the price", () => {
  /** @scenario "An organization that ran PII checks before the price is known by its use" */
  it("says yes when one ran the day before it started", async () => {
    const org = await dataPrivacyOverMemory({ checkedAt: [DAY_BEFORE] });

    await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(true);
  });

  /** @scenario "An organization that ran PII checks before the price is known by its use" */
  it("says yes when a guardrail ran, and no when only its own API calls did", async () => {
    const ranBy = async (checkedBy: "guardrail" | "gateway") => {
      const org = await dataPrivacyOverMemory({ checkedAt: [DAY_BEFORE], checkedBy });
      return org.app.ranPiiChecksBeforePayer(PROJECT);
    };

    await expect(ranBy("guardrail")).resolves.toBe(true);
    await expect(ranBy("gateway")).resolves.toBe(false);
  });

  /** @scenario "An organization whose PII checks were refused before the price is known by them" */
  it.each([false, true])(
    "says yes when its checks were only refused, guardrail %s",
    async (guardrail) => {
      setNow(START.subtract({ minutes: 1 }));
      const org = await dataPrivacyOverMemory({ paid: false });
      await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail })).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
      // Reading the usage writes what was counted.
      const usage = await org.app.findPiiRedactionUsage({ since: 0, until: Date.now() });
      setNow(START.add({ hours: 60 * 24 }));

      expect(usage).toMatchObject([{ outcome: "plan_required", batches: 1, characters: 40 }]);
      await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(true);
    },
  );

  /** @scenario "A refusal from after the price started does not make an organization older" */
  it.each([false, true])(
    "says no when it was refused only later, guardrail %s",
    async (guardrail) => {
      const org = await dataPrivacyOverMemory({ paid: false });
      await expect(org.app.evaluatePiiOnModel({ ...CHECK, guardrail })).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
      await org.app.findPiiRedactionUsage({ since: 0, until: Date.now() });

      await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(false);
    },
  );

  /** @scenario "Until the price starts every organization counts as one that ran PII checks" */
  it("says yes to an organization with no use until the price starts, and no from then on", async () => {
    setNow(START.subtract({ seconds: 1 }));
    const org = await dataPrivacyOverMemory({ paid: false });
    await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(true);

    setNow(START.add({ minutes: 2 }));
    await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(false);
  });

  /** @scenario "An organization that ran its first PII check later is new" */
  it("says no when the first ran on the day it started", async () => {
    const org = await dataPrivacyOverMemory({ checkedAt: [PII_CHECKS_PAYER_SINCE] });

    await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(false);
  });

  /** @scenario "An organization that ran its first PII check later is new" */
  it("says no when only its traces are masked", async () => {
    const org = await dataPrivacyOverMemory({ tracesUsedUsd: 1 });

    await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(false);
  });

  /** @scenario "An operator names an organization whose checks are older than the use that is kept" */
  it("says yes when an operator named it", async () => {
    const org = await dataPrivacyOverMemory({ flags: ["release_pii_checks_existing"] });

    await expect(org.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(true);
  });

  /** @scenario "A new check of an organization an operator named needs a payer all the same" */
  it.each([
    { payer: "on the free plan", org: { paid: false }, access: { kind: "plan_required" } },
    {
      payer: "with a price that is not accepted",
      org: { freeListed: true, flags: ["release_pii_checks_need_payer"] },
      access: { kind: "not_paid", reason: "price_not_accepted" },
    },
  ])("still tells a new check $payer what it needs", async ({ org, access }) => {
    const flags = [...(org.flags ?? []), "release_pii_checks_existing"];
    const named = await dataPrivacyOverMemory({ ...org, flags });

    await expect(named.app.ranPiiChecksBeforePayer(PROJECT)).resolves.toBe(true);
    await expect(named.app.getPiiEvaluationAccess(PROJECT)).resolves.toMatchObject(access);
    await expect(named.app.getPiiCheckTerms(PROJECT)).resolves.toMatchObject({
      terms: { kind: "not_accepted" },
    });
  });
});
