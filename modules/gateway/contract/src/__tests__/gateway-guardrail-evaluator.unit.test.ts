/**
 * What a guardrail's variables start with and what is wrong with them.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { describe, expect, it } from "vitest";

import {
  defaultGatewayGuardrailVariables,
  gatewayGuardrailVariableProblems,
} from "../gateway-guardrail-evaluator.ts";

const field = { name: "__proto__", isOptional: false };

describe("gateway guardrail variables", () => {
  /** @scenario "A variable named like an object's own machinery is still checked" */
  it("maps and checks a variable named __proto__", () => {
    const fields = [field];

    const defaults = defaultGatewayGuardrailVariables({
      fields,
      direction: "PRE",
      engineKind: "code",
    });
    const problems = gatewayGuardrailVariableProblems({
      variables: {},
      fields,
      direction: "PRE",
    });

    expect(Object.entries(defaults)).toEqual([["__proto__", "input"]]);
    expect(Object.entries(problems)).toEqual([["__proto__", expect.any(String)]]);
  });
});
