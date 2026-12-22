import { describe, expect, it } from "vitest";

import { FEATURE_FLAGS } from "../feature-flag.ts";

describe("the kept Instant Evals results flag", () => {
  const flag = FEATURE_FLAGS.find((f) => f.key === "release_instant_eval_results");

  /** @scenario "Kept results are on by default, on LangWatch Cloud and self-hosted" */
  it("is a product flag, on by default with no self-hosted exception", () => {
    expect(flag).toMatchObject({ scope: "PRODUCT", defaultValue: true });
    expect(flag).not.toHaveProperty("selfHostedDefaultValue");
  });
});
