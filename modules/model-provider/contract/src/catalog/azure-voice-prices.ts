/**
 * Azure OpenAI's Data Zone prices for voice, a tenth above its Global ones, so no session is billed
 * under its cost. From prices.azure.com, checked 2026-12-27. A model missing here is priced as
 * OpenAI's. Spec: specs/ai-gateway/realtime-sessions.feature
 */
import type { ModelCostRate } from "../model-provider.ts";

export const AZURE_VOICE_PRICES = {
  "gpt-realtime-2.1": {
    inputCostPerToken: 4.4e-6,
    outputCostPerToken: 26.4e-6,
    cacheReadCostPerToken: 0.44e-6,
    inputAudioCostPerToken: 35.2e-6,
    outputAudioCostPerToken: 70.4e-6,
    cacheReadAudioCostPerToken: 0.44e-6,
    inputImageCostPerToken: 5.5e-6,
  },
  "gpt-realtime-2.1-mini": {
    inputCostPerToken: 0.66e-6,
    outputCostPerToken: 2.64e-6,
    cacheReadCostPerToken: 0.066e-6,
    inputAudioCostPerToken: 11e-6,
    outputAudioCostPerToken: 22e-6,
    cacheReadAudioCostPerToken: 0.33e-6,
  },
  "gpt-4o-transcribe": {
    inputCostPerToken: 2.75e-6,
    outputCostPerToken: 11e-6,
    inputAudioCostPerToken: 6.6e-6,
  },
  // Priced by the hour: 1.122 and 0.297 USD.
  "gpt-live-transcribe": { inputCostPerSecond: 1.122 / 3600 },
  "gpt-transcribe": { inputCostPerSecond: 0.297 / 3600 },
} as const satisfies Readonly<Record<string, Omit<ModelCostRate, "model" | "regex">>>;
