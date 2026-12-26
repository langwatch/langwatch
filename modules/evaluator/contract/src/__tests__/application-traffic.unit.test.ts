/** @see modules/monitor/specs/online-evaluation-application-traffic.feature */
import { describe, expect, it } from "vitest";

import {
  applicationTrafficConditionOf,
  isApplicationTrafficCondition,
} from "../application-traffic.ts";

describe("applicationTrafficConditionOf", () => {
  /** @scenario "The default scope keeps traces with no origin yet" */
  it("keeps an empty origin and application, on a trace's attribute or a conversation's column", () => {
    expect(applicationTrafficConditionOf("trace")).toBe(
      "Attributes['langwatch.origin'] IN ('', 'application')",
    );
    expect(applicationTrafficConditionOf("conversation")).toBe("Origin IN ('', 'application')");
  });
});

describe("isApplicationTrafficCondition", () => {
  /** @scenario "The live application condition reads in the evaluation editor's words" */
  it("knows the condition however it is spaced, for its own item, and no other", () => {
    const trace = applicationTrafficConditionOf("trace");
    expect(isApplicationTrafficCondition({ condition: trace, item: "trace" })).toBe(true);
    expect(isApplicationTrafficCondition({ condition: trace, item: "conversation" })).toBe(false);
    const respaced = "Origin in ( '','application' )";
    expect(isApplicationTrafficCondition({ condition: respaced })).toBe(true);
    const simulation = "Origin IN ('', 'simulation')";
    expect(isApplicationTrafficCondition({ condition: simulation })).toBe(false);
  });
});
