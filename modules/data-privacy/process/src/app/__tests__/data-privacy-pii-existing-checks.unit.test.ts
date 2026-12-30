/**
 * @vitest-environment node
 * Whether an organization ran PII checks before they needed a payer, through the whole module.
 * Spec: modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { PII_CHECKS_PAYER_SINCE } from "@langwatch/data-privacy-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";

const PROJECT = { projectId: "project-1" };
const START = Temporal.Instant.from(PII_CHECKS_PAYER_SINCE);
const DAY_BEFORE = START.subtract({ hours: 1 }).toString();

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
