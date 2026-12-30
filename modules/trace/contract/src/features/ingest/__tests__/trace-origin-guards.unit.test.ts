/**
 * @vitest-environment node
 * Spec: specs/trace-processing/blank-trace-id-consumers.feature
 */
import { describe, expect, it } from "vitest";

import { addressesATrace, traceAddressingOf } from "../trace-origin-guards.ts";

/** Every way a stored trace id can name no trace: empty, NUL bytes, whitespace, or both. */
const BLANK_TRACE_IDS = [
  ["an empty id", ""],
  ["one NUL byte", "\u0000"],
  ["four NUL bytes", "\u0000\u0000\u0000\u0000"],
  ["a space", " "],
  ["a tab and a newline", "\t\n"],
  ["NUL bytes inside spaces", " \u0000 "],
] as const;

describe("addressesATrace()", () => {
  describe("when the id has nothing left once NUL bytes and whitespace are removed", () => {
    /** @scenario "Trace's rule says which ids address a trace" */
    it.each(BLANK_TRACE_IDS)("answers false for %s", (_, traceId) => {
      expect(addressesATrace(traceId)).toBe(false);
    });
  });

  describe("when the id holds anything else", () => {
    /** @scenario "Trace's rule says which ids address a trace" */
    it.each([
      ["a W3C id", "4bf92f3577b34da6a3ce929d0e0e4736"],
      ["an SDK's own id", "trace_7Vb2kQ"],
      ["an id with a NUL byte among its characters", "ab\u0000cd"],
      ["the W3C all-zero id", "00000000000000000000000000000000"],
    ])("answers true for %s", (_, traceId) => {
      expect(addressesATrace(traceId)).toBe(true);
    });
  });
});

describe("traceAddressingOf()", () => {
  describe("when the consumer's trace id addresses no trace", () => {
    /** @scenario "Trace's rule says which ids address a trace" */
    it("returns the consumer, tenant and id length to log the skip under", () => {
      expect(
        traceAddressingOf({ traceId: "\u0000\u0000", tenantId: "tenant-1", consumer: "lane" }),
      ).toEqual({
        addresses: false,
        skip: { consumer: "lane", tenantId: "tenant-1", traceIdLength: 2 },
      });
    });
  });

  describe("when the id addresses a trace", () => {
    /** @scenario "Trace's rule says which ids address a trace" */
    it("returns nothing to skip", () => {
      expect(
        traceAddressingOf({ traceId: "trace_7Vb2kQ", tenantId: "tenant-1", consumer: "lane" }),
      ).toEqual({ addresses: true });
    });
  });
});
