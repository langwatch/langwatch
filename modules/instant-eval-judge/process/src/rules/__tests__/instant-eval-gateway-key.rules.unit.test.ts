/**
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 */
import { describe, expect, it } from "vitest";

import {
  instantEvalGatewayKeyFailureOf,
  instantEvalGatewayKeyStateOf,
  isInstantEvalGatewayKeyFresh,
} from "../instant-eval-gateway-key.rules.ts";

describe("instantEvalGatewayKeyStateOf", () => {
  /** @scenario "A half-set or unverifiable gateway refuses boot" */
  it.each([
    [
      "structural and live",
      { config: { traceContent: "structural" }, revokedAt: null },
      "structural",
    ],
    ["unknown to the gateway", null, "not_structural"],
    ["revoked", { config: { traceContent: "structural" }, revokedAt: {} }, "not_structural"],
    ["content", { config: { traceContent: "content" }, revokedAt: null }, "not_structural"],
    ["defaulting to content", { config: {}, revokedAt: null }, "not_structural"],
  ])("reads a key %s as %s", (_name, record, state) => {
    expect(instantEvalGatewayKeyStateOf(record)).toBe(state);
  });
});

describe("instantEvalGatewayKeyFailureOf", () => {
  it("names the error's class and message and nothing else", () => {
    expect(instantEvalGatewayKeyFailureOf(new RangeError("database down"))).toEqual({
      errorClass: "RangeError",
      errorMessage: "database down",
    });
    expect(instantEvalGatewayKeyFailureOf("boom")).toEqual({
      errorClass: "string",
      errorMessage: undefined,
    });
  });
});

describe("isInstantEvalGatewayKeyFresh", () => {
  /** @scenario "The key is read again while the judge runs" */
  it("trusts a read for a minute and not after", () => {
    expect(isInstantEvalGatewayKeyFresh({ checkedAt: 0, now: 59_999 })).toBe(true);
    expect(isInstantEvalGatewayKeyFresh({ checkedAt: 0, now: 60_000 })).toBe(false);
  });
});
