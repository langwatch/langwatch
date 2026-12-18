/**
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 */
import { describe, expect, it } from "vitest";

import {
  instantEvalGatewayKeyVerdictOf,
  isInstantEvalGatewayKeyFresh,
} from "../instant-eval-gateway-key.rules.ts";

describe("instantEvalGatewayKeyVerdictOf", () => {
  /** @scenario "The key is read again while the judge runs" */
  it("accepts a structural, live key with no event", () => {
    const record = { config: { traceContent: "structural" }, revokedAt: null };

    expect(instantEvalGatewayKeyVerdictOf({ record })).toEqual({ state: "structural" });
  });

  /** @scenario "The key is read again while the judge runs" */
  it.each([
    ["is unknown to the gateway", null, "was not found by the gateway"],
    ["is revoked", { config: { traceContent: "structural" }, revokedAt: {} }, "is revoked"],
    [
      "traces content",
      { config: { traceContent: "content" }, revokedAt: null },
      "not traceContent structural",
    ],
    ["defaults to content", { config: {}, revokedAt: null }, "not traceContent structural"],
  ])("logs one error and refuses a key that %s", (_name, record, words) => {
    const verdict = instantEvalGatewayKeyVerdictOf({ record });

    expect(verdict.state).toBe("not_structural");
    expect(verdict.event).toMatchObject({
      level: "error",
      message: expect.stringContaining(words),
      fields: { problem: "key_not_structural" },
    });
    expect(verdict.event?.message).toContain("its legs skip");
  });

  /** @scenario "The judge starts while the gateway is unreachable, and its gateway legs open once the key reads as structural" */
  it("reports a failed lookup as an outage, logging the error's class and message only", () => {
    const verdict = instantEvalGatewayKeyVerdictOf({ error: new RangeError("database down") });

    expect(verdict).toEqual({
      state: "unreadable",
      event: {
        level: "error",
        message: expect.stringContaining("an outage, not a bad key"),
        fields: {
          problem: "key_unreadable",
          errorClass: "RangeError",
          errorMessage: "database down",
        },
      },
    });
  });

  it("reports a thrown non-error by its type", () => {
    const verdict = instantEvalGatewayKeyVerdictOf({ error: "boom" });

    expect(verdict.event?.fields).toEqual({
      problem: "key_unreadable",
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
