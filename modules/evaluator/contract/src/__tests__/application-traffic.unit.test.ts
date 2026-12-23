/** @see modules/monitor/specs/online-evaluation-application-traffic.feature */
import { describe, expect, it } from "vitest";

import { applicationTrafficConditionOf } from "../application-traffic.ts";

describe("applicationTrafficConditionOf", () => {
  /** @scenario "The default scope keeps traces with no origin yet" */
  it("keeps an empty origin and application, on a trace's attribute or a conversation's column", () => {
    expect(applicationTrafficConditionOf("trace")).toBe(
      "Attributes['langwatch.origin'] IN ('', 'application')",
    );
    expect(applicationTrafficConditionOf("conversation")).toBe("Origin IN ('', 'application')");
  });
});
