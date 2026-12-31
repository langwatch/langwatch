/**
 * Which PII checks are older than their price.
 * Spec: modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  isBeforePiiChecksPayer,
  PII_CHECKS_PAYER_SINCE,
  piiCheckDatingOf,
  piiChecksPayerSince,
} from "../data-privacy.pii-existing-checks.ts";

const at = (moment: string) => Temporal.Instant.from(moment).epochMilliseconds;

describe("given the moment PII checks start to need a payer", () => {
  /** @scenario "A check that keeps its age is older than any price" */
  it("dates a moved check that keeps its age before every price", () => {
    const later = Temporal.Instant.from("2027-03-01T00:00:00Z");
    const moved = { madeAt: later, movedAt: later, evaluatorMadeAt: later };

    expect(piiCheckDatingOf({ ...moved, keepsAge: false })).toEqual({ kind: "evaluator_versions" });
    const dating = piiCheckDatingOf({ ...moved, keepsAge: true });
    expect(dating.kind).toBe("own_date");
    if (dating.kind !== "own_date") return;
    const since = "1999-01-01T00:00:00Z";
    expect(isBeforePiiChecksPayer({ at: dating.at.epochMilliseconds, since })).toBe(true);
  });

  it("is written as a moment that can be read", () => {
    expect(piiChecksPayerSince()).toBe(at(PII_CHECKS_PAYER_SINCE));
  });

  /** @scenario "The moment the price starts holds in every time zone" */
  it.each([
    { made: "2027-03-01T00:30:00+01:00", older: true },
    { made: "2027-02-28T23:59:59.999Z", older: true },
    { made: "2027-03-01T01:00:00+01:00", older: false },
    { made: "2027-02-28T19:00:00-05:00", older: false },
  ])("answers $older for a check made at $made", ({ made, older }) => {
    const since = "2027-03-01T00:00:00Z";

    expect(isBeforePiiChecksPayer({ at: at(made), since })).toBe(older);
  });

  /** @scenario "A start that is no moment, or is still to come, leaves every check as it was" */
  it.each(["", "2027-13-45T00:00:00Z", "12 January 2027", "2999-01-01T00:00:00Z"])(
    "counts a check as older when the start is written as %j",
    (since) => {
      expect(isBeforePiiChecksPayer({ at: at("2027-06-01T12:00:00Z"), since })).toBe(true);
    },
  );

  /** @scenario "A start that is no moment, or is still to come, leaves every check as it was" */
  it("counts a check whose own age cannot be read as older", () => {
    expect(isBeforePiiChecksPayer({ at: Number.NaN })).toBe(true);
  });
});
