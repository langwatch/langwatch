/**
 * Which server tips a person sees beside the registry description: the ones that add to it.
 * Spec: specs/features/handled-error-presentation.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError, supplementalTips } from "../presentation.ts";
import type { HandledErrorShape } from "../read-handled-error.ts";
import { remediation } from "../remediation.ts";

const description = "Narrow the time range or add a filter, then try again.";

describe("supplementalTips", () => {
  describe("when a tip only repeats part of the description", () => {
    /** @scenario "A tip that repeats our copy is dropped, one that adds to it is kept" */
    it("drops it", () => {
      expect(supplementalTips({ tips: ["Narrow the time range"], description })).toEqual([]);
    });
  });

  describe("when a tip repeats the description and adds a step", () => {
    /** @scenario "A tip that repeats our copy is dropped, one that adds to it is kept" */
    it("keeps it, since the added step is new", () => {
      const tip =
        "Narrow the time range or add a filter, then try again. If this continues, contact support.";
      expect(supplementalTips({ tips: [tip], description })).toEqual([tip]);
    });
  });

  describe("when there is no description", () => {
    it("keeps every tip for people and drops the ones naming meta", () => {
      expect(
        supplementalTips({ tips: ["Retry shortly", "Read `meta.status`"], description: "" }),
      ).toEqual(["Retry shortly"]);
    });
  });

  describe.each([
    ["a cause a retry can clear", true],
    ["a lasting cause", false],
  ])("when lwql_unavailable for %s reaches a person", (_cause, retryable) => {
    /** @scenario "A tip that repeats our copy is dropped, one that adds to it is kept" */
    it("shows no tip, since each one repeats that cause's description", () => {
      const refusal: HandledErrorShape = {
        code: "lwql_unavailable",
        meta: {},
        httpStatus: 503,
        fault: "platform",
        retryable,
        tips: [],
        docsUrl: undefined,
        traceId: undefined,
        reasons: [],
      };
      const { description } = explainHandledError(refusal);
      const tips = remediation("lwql_unavailable", { retryable }).tips ?? [];

      expect(tips.length).toBeGreaterThan(0);
      expect(supplementalTips({ tips, description })).toEqual([]);
    });
  });

  describe("when no bill can charge the organization for PII checks", () => {
    /** @scenario "A price that no bill can charge closes the dialog" */
    it("names our support address once", () => {
      const refusal: HandledErrorShape = {
        code: "pii_financing_not_chargeable",
        meta: {},
        httpStatus: 409,
        fault: "customer",
        retryable: false,
        tips: [],
        docsUrl: undefined,
        traceId: undefined,
        reasons: [],
      };
      const { description } = explainHandledError(refusal);
      const tips = remediation("pii_financing_not_chargeable").tips ?? [];

      const shown = [description, ...supplementalTips({ tips, description })].join(" ");
      expect(shown.split("support@langwatch.ai")).toHaveLength(2);
    });
  });
});
