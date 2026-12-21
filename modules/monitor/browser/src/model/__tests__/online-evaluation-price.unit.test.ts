import { describe, expect, it } from "vitest";

import { pricePerThousand, promptCacheShareText } from "../online-evaluation-price.ts";

describe("pricePerThousand", () => {
  /** @scenario "A judge's price per 1,000 reads in dollars, or under a cent" */
  it("reads the cost of 1,000 calls in dollars", () => {
    expect(pricePerThousand(0.0004)).toBe("$0.40 per 1,000");
  });

  it("says under a cent when 1,000 calls cost less than $0.01", () => {
    expect(pricePerThousand(0.000004)).toBe("under $0.01 per 1,000");
  });

  it("says nothing when the judge is not priced", () => {
    expect(pricePerThousand(null)).toBeUndefined();
  });
});

describe("promptCacheShareText", () => {
  /** @scenario "The prompt cache share reads as a whole percent" */
  it("reads a share as a whole percent, under one percent, or nothing", () => {
    expect(promptCacheShareText(0.624)).toBe("62% cached");
    expect(promptCacheShareText(1)).toBe("100% cached");
    expect(promptCacheShareText(0.004)).toBe("under 1% cached");
    expect(promptCacheShareText(0)).toBeUndefined();
    expect(promptCacheShareText(null)).toBeUndefined();
    expect(promptCacheShareText(undefined)).toBeUndefined();
  });
});
