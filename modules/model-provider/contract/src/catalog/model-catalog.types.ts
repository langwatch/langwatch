/**
 * Types for the LLM Model Registry These types define the structure of llmModels.json which
 * contains model metadata including pricing, parameters, and capabilities.
 */

// ============================================================================
// Pricing Types
// ============================================================================

/**
 * Pricing information for a model
 */
export type LLMModelPricing = {
  inputCostPerToken: number;
  outputCostPerToken: number;
  // Optional extended pricing fields
  inputCacheReadPerToken?: number;
  // Writing to the prompt cache, priced by how long the entry lives. `inputCacheWritePerToken`
  // is the short-lived rate (Anthropic's 5 minute entry, 1.25x the input rate);
  // `inputCacheWrite1hPerToken` is the hour-long one (2x the input rate).
  inputCacheWritePerToken?: number;
  inputCacheWrite1hPerToken?: number;
  // Image token rates for the token-billed image models (OpenAI's gpt-image family).
  // `imageCostPerToken` is the price per INPUT image token, what an edit call pays for the
  // pixels it reads; `imageOutputCostPerToken` is the price per OUTPUT image token, what every
  // generated image is billed by. Text prompt tokens on the same call price at
  // `inputCostPerToken`. The counts these price are disjoint from the text token counts.
  imageCostPerToken?: number;
  imageOutputCostPerToken?: number;
  // Audio token rates. `audioCostPerToken` is the INPUT side, the only one
  // the upstream catalog carries; `audioOutputCostPerToken` is the output
  // side, hand-curated in llmModels.overlay.json and otherwise derived at
  // load time for OpenAI's audio families, which price it at twice the
  // input rate.
  audioCostPerToken?: number;
  audioOutputCostPerToken?: number;
  internalReasoningCostPerToken?: number;
  webSearchCostPerQuery?: number;
  // Audio pricing: TTS models bill per input character synthesized,
  // STT models per second of audio transcribed. Matched against the
  // gen_ai.usage.input_chars / gen_ai.usage.audio_seconds span attrs
  // the gateway emits. Hand-curated in llmModels.overlay.json — the
  // OpenRouter sync has no per-character/per-second price data.
  inputCostPerCharacter?: number;
  inputCostPerSecond?: number;
  /** Rates that replace the base ones for a request whose prompt is longer than a threshold. */
  promptLengthTiers?: LLMModelPromptLengthTier[];
};

/**
 * One prompt-length tier, applied when a request's prompt (input, cache reads and cache writes
 * together) is over `abovePromptTokens`. It sets only the prices it states; the rest stay at the
 * base price. OpenRouter publishes these as `pricing.overrides` with `min_prompt_tokens`.
 */
export type LLMModelPromptLengthTier = {
  abovePromptTokens: number;
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  inputCacheReadPerToken?: number;
  inputCacheWritePerToken?: number;
  inputCacheWrite1hPerToken?: number;
};

// ============================================================================
// Reasoning Configuration Types
// ============================================================================

export type ReasoningEffortOption = "none" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * Reasoning/thinking parameter configuration for a model
 */
export type ReasoningConfig = {
  /** Whether reasoning/thinking is supported */
  supported: boolean;
  /** Parameter name used in API (reasoning_effort, effort, thinkingLevel, etc.) */
  parameterName: string;
  /** Allowed values for this model */
  allowedValues: ReasoningEffortOption[];
  /** Default value if not specified */
  defaultValue: ReasoningEffortOption;
  /** Whether reasoning can be disabled (set to none) */
  canDisable: boolean;
};

/** The request parameters a model can take its output token limit as. */
export type OutputTokensParameter = "max_tokens" | "max_completion_tokens";

// ============================================================================
// Model Entry Type
// ============================================================================

/**
 * A single LLM model entry
 */
export type LLMModelEntry = {
  /** Full model ID, e.g. "openai/gpt-5" */
  id: string;
  /** Human-readable name, e.g. "GPT-5" */
  name: string;
  /** Provider key (may be mapped from source format) */
  provider: string;
  /** Pricing information */
  pricing: LLMModelPricing;
  /** Maximum context window size in tokens */
  contextLength: number;
  /** Maximum completion/output tokens (null if not specified) */
  maxCompletionTokens: number | null;
  /** List of supported API parameters */
  supportedParameters: string[];
  /** Default parameter values (null if not specified) */
  defaultParameters: Record<string, unknown> | null;
  /** Raw modality string, e.g. "text->text" */
  modality: string;
  /** Derived mode: "chat", "embedding", "audio" (TTS/STT) or "image" (generation/edit) */
  mode: "chat" | "embedding" | "audio" | "image";
  /** Model description (optional) */
  description?: string;
  // Multimodal support flags
  supportsImageInput: boolean;
  supportsAudioInput: boolean;
  supportsImageOutput: boolean;
  supportsAudioOutput: boolean;
  /** Reasoning/thinking configuration (undefined if not supported) */
  reasoningConfig?: ReasoningConfig;
  /**
   * The request parameter the model takes its output token limit as. Undefined means
   * `max_tokens`; OpenAI's reasoning models refuse it and take only `max_completion_tokens`.
   */
  outputTokensParameter?: OutputTokensParameter;
};

// ============================================================================
// Registry Type
// ============================================================================

/**
 * The complete model registry format (llmModels.json)
 */
export type LLMModelRegistry = {
  /** ISO timestamp of when the registry was last updated */
  updatedAt: string;
  /** Total number of models in the registry */
  modelCount: number;
  /** All models indexed by their full ID */
  models: Record<string, LLMModelEntry>;
};

// ============================================================================
// Provider Mapping
// ============================================================================

/**
 * Mapping from external provider names to our internal provider keys
 */
export type ProviderMapping = Record<string, string>;

/**
 * Default provider mapping
 * Maps OpenRouter provider names to litellm/internal format where they differ
 */
export const DEFAULT_PROVIDER_MAPPING: ProviderMapping = {
  // These are mappings where source differs from litellm
  google: "gemini",
  "x-ai": "xai",
  // Most providers match directly and don't need mapping
};
