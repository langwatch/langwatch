/**
 * The made-up prices the live run's suites use, for the backends of the synthetic route table.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

export const LIVE_PRICING = {
  version: "test",
  backends: {
    "decision-a": { usdPerMillionInputTokens: 0.1 },
    "decision-b": { usdPerMillionInputTokens: 0.042 },
    "llm-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0.5 },
    "llm-b": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0.5 },
  },
};
