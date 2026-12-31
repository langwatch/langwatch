/**
 * Azure OpenAI's Data Zone prices for voice, the highest it charges in a data zone or globally.
 * From prices.azure.com, checked 2026-12-27. A model missing here is priced as OpenAI's.
 * Spec: specs/ai-gateway/realtime-sessions.feature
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
  "gpt-realtime-2": {
    inputCostPerToken: 4.8e-6,
    outputCostPerToken: 28.8e-6,
    cacheReadCostPerToken: 0.48e-6,
    inputAudioCostPerToken: 38.4e-6,
    outputAudioCostPerToken: 76.8e-6,
    cacheReadAudioCostPerToken: 0.48e-6,
    inputImageCostPerToken: 6e-6,
  },
  // Also the price of gpt-realtime-1.5, which matches this name.
  "gpt-realtime": {
    inputCostPerToken: 4.4e-6,
    outputCostPerToken: 17.6e-6,
    cacheReadCostPerToken: 0.44e-6,
    inputAudioCostPerToken: 35.2e-6,
    outputAudioCostPerToken: 70.4e-6,
    cacheReadAudioCostPerToken: 0.44e-6,
    inputImageCostPerToken: 5.5e-6,
  },
  "gpt-realtime-mini": {
    inputCostPerToken: 0.66e-6,
    outputCostPerToken: 2.64e-6,
    cacheReadCostPerToken: 0.066e-6,
    inputAudioCostPerToken: 11e-6,
    outputAudioCostPerToken: 22e-6,
    cacheReadAudioCostPerToken: 0.33e-6,
    inputImageCostPerToken: 0.88e-6,
  },
  "gpt-4o-transcribe": {
    inputCostPerToken: 2.75e-6,
    outputCostPerToken: 11e-6,
    inputAudioCostPerToken: 6.6e-6,
  },
  "gpt-4o-mini-transcribe": {
    inputCostPerToken: 1.375e-6,
    outputCostPerToken: 5.5e-6,
    inputAudioCostPerToken: 3.3e-6,
  },
  // OpenAI Live, priced by the hour the session is open.
  "gpt-live-1": { inputCostPerSecond: 3.6 / 3600 },
  "gpt-live-1.1": { inputCostPerSecond: 3.6 / 3600 },
  "gpt-live-1.2": { inputCostPerSecond: 3.6 / 3600 },
  // Priced by the hour. Azure lists no Data Zone price for whisper, so it takes OpenAI's.
  "gpt-realtime-translate": { inputCostPerSecond: 2.448 / 3600 },
  "gpt-realtime-whisper": { inputCostPerSecond: 1.02 / 3600 },
  "gpt-live-transcribe": { inputCostPerSecond: 1.122 / 3600 },
  "gpt-transcribe": { inputCostPerSecond: 0.297 / 3600 },
} as const satisfies Readonly<Record<string, Omit<ModelCostRate, "model" | "regex">>>;
