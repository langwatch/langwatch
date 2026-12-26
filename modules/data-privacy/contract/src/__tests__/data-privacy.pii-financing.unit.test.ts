/**
 * Spec: modules/data-privacy/specs/pii-model-financing.feature
 */
import { describe, expect, it } from "vitest";

import { changesPiiSettings } from "../data-privacy.pii-financing.ts";

describe("changesPiiSettings", () => {
  /** @scenario "The same PII settings in another order, or listed twice, are no change" */
  it("reads a list by what it holds", () => {
    const before = { level: "strict" as const, fields: ["input", "output", "input"] };
    const after = { level: "strict" as const, fields: ["output", "input"] };

    expect(changesPiiSettings({ before, after })).toBe(false);
    expect(changesPiiSettings({ before, after: { ...after, fields: ["input"] } })).toBe(true);
  });
});
