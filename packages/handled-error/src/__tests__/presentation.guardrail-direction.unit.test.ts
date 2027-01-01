/**
 * What moving a guardrail that keys still run tells the reader.
 * Spec: modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { describe, expect, it } from "vitest";

import { explainHandledError } from "../presentation.ts";

describe("given a gateway_guardrail_direction_in_use refusal", () => {
  /** @scenario "When an attached guardrail runs is changed only once no key runs it" */
  it.each([
    { keys: ["Support", "Sales"], says: "attached to: Support, Sales. Remove it" },
    { keys: Array.from({ length: 12 }, () => "Key"), says: "Key and 2 more. Remove it" },
    { keys: undefined, says: "attached to: at least one key." },
  ])("names the keys to change first, given $keys", ({ keys, says }) => {
    const { description } = explainHandledError({
      code: "gateway_guardrail_direction_in_use",
      meta: { keys },
      httpStatus: 409,
      fault: "customer",
      retryable: false,
      tips: [],
      docsUrl: undefined,
      traceId: undefined,
      reasons: [],
    });
    expect(description).toContain(says);
  });
});
