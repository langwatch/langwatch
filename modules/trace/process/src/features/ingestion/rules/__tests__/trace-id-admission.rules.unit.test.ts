/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import {
  traceIdRefusalCounts,
  traceIdRefusalMessage,
  traceIdVerdictOf,
} from "../trace-id-admission.rules.ts";

const ZERO_ID = "0".repeat(32);

describe("traceIdVerdictOf", () => {
  describe("given an id that names no trace at any entry", () => {
    /** @scenario "The rule refuses only ids that name no trace" */
    it.each([
      ["", "blank"],
      [" ", "blank"],
      ["\t\n", "blank"],
      ["\uFEFF", "blank"],
      ["\u0000", "nul_byte"],
      ["\u0000\u0000\u0000\u0000", "nul_byte"],
      ["ab\u0000cd", "nul_byte"],
      ["\u0000 ", "nul_byte"],
    ] as const)("refuses %j as %s in both formats", (traceId, refusal) => {
      expect(traceIdVerdictOf({ traceId, format: "otlp" })).toBe(refusal);
      expect(traceIdVerdictOf({ traceId, format: "free_form" })).toBe(refusal);
    });
  });

  describe("given the all-zero OpenTelemetry id", () => {
    /** @scenario "The rule refuses only ids that name no trace" */
    it("refuses it over OTLP, where the protocol defines it as invalid", () => {
      expect(traceIdVerdictOf({ traceId: ZERO_ID, format: "otlp" })).toBe("zero");
    });

    /** @scenario "The rule refuses only ids that name no trace" */
    it("accepts it as a free-form id, which has no invalid value but blank and NUL", () => {
      expect(traceIdVerdictOf({ traceId: ZERO_ID, format: "free_form" })).toBe("names_a_trace");
    });
  });

  describe("given any other id", () => {
    /** @scenario "The rule refuses only ids that name no trace" */
    it.each([
      ["0123456789abcdef0123456789abcdef"],
      ["trace-1"],
      ["S2l0dGVuIGFyZSBjdXRlIQ=="],
      ["0123456789abcdef"],
      ["0"],
      ["00"],
      ["0".repeat(16)],
      [` ${ZERO_ID} `],
    ])("accepts %j over OTLP and as a free-form id", (traceId) => {
      expect(traceIdVerdictOf({ traceId, format: "otlp" })).toBe("names_a_trace");
      expect(traceIdVerdictOf({ traceId, format: "free_form" })).toBe("names_a_trace");
    });
  });
});

describe("traceIdRefusalMessage", () => {
  it("names the subject and the reason", () => {
    expect(traceIdRefusalMessage({ refusal: "nul_byte", subject: "span trace id" })).toBe(
      "span trace id holds a NUL byte",
    );
  });
});

describe("traceIdRefusalCounts", () => {
  it("counts the spans each reason refused", () => {
    expect(traceIdRefusalCounts(["blank", "zero", "blank"])).toEqual({ blank: 2, zero: 1 });
  });
});
