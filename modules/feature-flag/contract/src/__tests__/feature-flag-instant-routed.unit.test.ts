import { describe, expect, it } from "vitest";

import { FEATURE_FLAGS } from "../feature-flag.ts";

describe("the routed Instant flag", () => {
  const flag = FEATURE_FLAGS.find((f) => f.key === "release_instant_evals_routed");

  /** @scenario "Routed Instant has one umbrella flag, off everywhere by default" */
  it("is a product flag, off on LangWatch Cloud and on a self-hosted install", () => {
    expect(flag).toMatchObject({
      scope: "PRODUCT",
      defaultValue: false,
      selfHostedDefaultValue: false,
    });
  });

  /** @scenario "Every Instant call has its own routing flag, off everywhere by default" */
  it("keeps every other call behind its own flag, off everywhere", () => {
    expect(
      FEATURE_FLAGS.find((f) => f.key === "release_instant_evals_routed_every_call"),
    ).toMatchObject({ scope: "PRODUCT", defaultValue: false, selfHostedDefaultValue: false });
  });

  /** @scenario "The queries-only flag keeps its scope" */
  it("leaves the search router flag's scope and defaults as they were", () => {
    const search = FEATURE_FLAGS.find((f) => f.key === "release_instant_evals_search_router");
    expect(search).toMatchObject({
      scope: "PRODUCT",
      defaultValue: false,
      selfHostedDefaultValue: false,
    });
    expect(search?.description).toMatch(/judged LangWatchQL queries/);
  });
});
