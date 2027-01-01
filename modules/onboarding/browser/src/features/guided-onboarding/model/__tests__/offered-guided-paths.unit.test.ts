/**
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { describe, expect, it } from "vitest";

import { guidedPathsOffered } from "../offered-guided-paths.ts";

describe("guidedPathsOffered", () => {
  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("offers the four classic paths in today's order when Models is not offered", () => {
    expect(guidedPathsOffered({ modelsOffered: false })).toEqual([
      "llmops",
      "coding",
      "gateway",
      "governance",
    ]);
  });

  /** @scenario "LangWatch Models is a fifth card when both flags are on" */
  it("puts Models last when it is offered", () => {
    expect(guidedPathsOffered({ modelsOffered: true })).toEqual([
      "llmops",
      "coding",
      "gateway",
      "governance",
      "models",
    ]);
  });
});
