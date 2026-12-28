/**
 * The release flag for credits paying API calls to LangWatch models stays off until launch, so a
 * model call is never refused for credits nobody can buy (ADR-252 decision 8).
 * @see enterprise/modules/billing/specs/model-credits.feature
 */
import { describe, expect, it } from "vitest";

import { pickFlagDefinition } from "../feature-flag.ts";
import { FRONTEND_FEATURE_FLAGS } from "../frontend-feature-flags.ts";

describe("the release_model_credits flag", () => {
  const flag = pickFlagDefinition("release_model_credits");

  /** @scenario "The model credits flag is off by default, on Cloud and self-hosted" */
  it("is a product flag, off until an operator rule turns it on, self-hosted included", () => {
    expect(flag).toMatchObject({ scope: "PRODUCT", defaultValue: false });
    expect(flag?.selfHostedDefaultValue ?? flag?.defaultValue).toBe(false);
  });

  /** @scenario "The model credits flag is off by default, on Cloud and self-hosted" */
  it("is read by the browser, so the Credits box shows when it alone is on", () => {
    expect(FRONTEND_FEATURE_FLAGS).toContain("release_model_credits");
  });
});
