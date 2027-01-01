/**
 * The parts of a Gemini Live Duplex session not priced as a second of audio, each under the model's
 * id and a suffix the gateway reports it by. From ai.google.dev/gemini-api/docs/pricing, checked
 * 2026-12-27. Spec: specs/ai-gateway/realtime-sessions.feature
 */
import type { ModelCostRate } from "../model-provider.ts";

export const GEMINI_LIVE_PART_PRICES = {
  "gemini-live-duplex-1:video": { inputCostPerSecond: 0.105 / 60 },
  "gemini-live-duplex-1:standby": { inputCostPerSecond: 0.02 / 60 },
  "gemini-live-duplex-1:thinking": {
    inputCostPerToken: 1.5e-6,
    outputCostPerToken: 7.5e-6,
    cacheReadCostPerToken: 0.075e-6,
  },
} as const satisfies Readonly<Record<string, Omit<ModelCostRate, "model" | "regex">>>;
