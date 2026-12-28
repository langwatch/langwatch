import { langyModelOverrideSchema } from "@langwatch/langy-contract";
import { platformHealthProbeModelSchema } from "@langwatch/platform-health-contract";
import { describe, expect, it } from "vitest";

/** The probe model rides Langy's model override on the wire, so both must judge a value alike. */
const CASES: readonly (readonly [value: string, accepted: boolean])[] = [
  ["openai/gpt-6-luna", true],
  ["anthropic/claude-haiku-4-5", true],
  ["openai/" + "a".repeat(193), true],
  ["openai/" + "a".repeat(194), false],
  ["gpt-6-luna", false],
  ["openai/", false],
  ["/gpt-6-luna", false],
  ["open ai/gpt-6-luna", false],
  ["openai//gpt-6-luna", false],
  ["openai/gpt@6", false],
];

describe("given the platform health probe model setting and Langy's model override", () => {
  it.each(CASES)("both answer the same for %j (accepted: %s)", (value, accepted) => {
    expect(platformHealthProbeModelSchema.validate(value)).toBe(accepted);
    expect(langyModelOverrideSchema.validate(value)).toBe(accepted);
  });
});
