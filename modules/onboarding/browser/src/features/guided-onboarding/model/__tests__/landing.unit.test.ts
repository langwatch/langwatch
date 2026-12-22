/**
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { describe, expect, it } from "vitest";

import { GUIDED_PATH_SPACE, guidedLandingAddress, guidedPathForSpace } from "../landing.ts";

describe("guidedLandingAddress", () => {
  /** @scenario "Models lands on the Models Overview, or on the traces when the area is not available" */
  it("lands Models on its Overview where the area is available", () => {
    expect(
      guidedLandingAddress({ path: "models", projectSlug: "acme", modelsAvailable: true }),
    ).toBe("/gateway/models");
  });

  /** @scenario "Models lands on the Models Overview, or on the traces when the area is not available" */
  it("falls back to the project's traces when the area is not available", () => {
    expect(
      guidedLandingAddress({ path: "models", projectSlug: "acme", modelsAvailable: false }),
    ).toBe("/acme/traces");
  });

  /** @scenario "Each path lands on its own page" */
  it("leaves every other path as it was, whatever the area says", () => {
    for (const modelsAvailable of [true, false]) {
      expect(guidedLandingAddress({ path: "gateway", projectSlug: "acme", modelsAvailable })).toBe(
        "/gateway",
      );
      expect(guidedLandingAddress({ path: "llmops", projectSlug: "acme", modelsAvailable })).toBe(
        "/acme/traces",
      );
    }
  });
});

describe("the space of a path", () => {
  /** @scenario "no space offers LangWatch Models" */
  it("gives Models no space and every space its own path", () => {
    expect(GUIDED_PATH_SPACE.models).toBeNull();
    expect(guidedPathForSpace("gateway")).toBe("gateway");
    expect(guidedPathForSpace("me")).toBe("coding");
  });
});
