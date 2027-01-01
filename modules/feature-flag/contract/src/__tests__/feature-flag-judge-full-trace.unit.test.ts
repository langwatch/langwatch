import { describe, expect, it } from "vitest";

import { FEATURE_FLAGS } from "../feature-flag.ts";

describe("the LangWatch Judge full trace flag", () => {
  /** @scenario "The full trace flag is off by default, on Cloud and self-hosted" */
  it("is a product flag, off everywhere until someone turns it on", () => {
    const flag = FEATURE_FLAGS.find(({ key }) => key === "release_langwatch_judge_full_trace");

    expect(flag).toMatchObject({
      scope: "PRODUCT",
      defaultValue: false,
      selfHostedDefaultValue: false,
      whenUnreadable: "off",
    });
  });
});
