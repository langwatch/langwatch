import { E164_PHONE_PATTERN } from "@langwatch/agent-contract";
import type { Named } from "@langwatch/module";
import { Temporal, type Instant } from "@langwatch/time";
import { z } from "zod";

import { CODEX_ALLOWED_FEATURE_KEYS } from "./catalog/codex-restrictions.ts";
import type { CustomModelEntry } from "./custom-model.ts";
import { isGoogleLocation, isGoogleProject } from "./model-provider-credential.ts";
import { codexTokenKeysSchema } from "./model-provider.ts";
import type { ModelProviderScope } from "./model-provider.ts";

const googleLocationSchema = z.string().trim().refine(isGoogleLocation, {
  message: "Enter a Google Cloud location, for example us-central1, global or eu",
});
const googleProjectSchema = z.string().trim().refine(isGoogleProject, {
  message: "Enter a Google Cloud project ID or number",
});

const parameterConstraintSchemaDefinition = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .strict();
export interface ParameterConstraintSchema extends Named<
  typeof parameterConstraintSchemaDefinition
> {}
export const parameterConstraintSchema: ParameterConstraintSchema =
  parameterConstraintSchemaDefinition;
export type ParameterConstraint = z.infer<typeof parameterConstraintSchema>;

const parameterConstraintsSchemaDefinition = z.record(z.string(), parameterConstraintSchema);
export interface ParameterConstraintsSchema extends Named<
  typeof parameterConstraintsSchemaDefinition
> {}
export const parameterConstraintsSchema: ParameterConstraintsSchema =
  parameterConstraintsSchemaDefinition;
export type ParameterConstraints = z.infer<typeof parameterConstraintsSchema>;

export type ModelProviderDefinition = {
  name: string;
  /** `decision`: holds a key for an Instant Evals decision model only (ADR-182). */
  type: "llm" | "safety" | "decision";
  /** Set on a decision provider the AI gateway relays on this one route (ADR-182 decision 3). */
  gatewayRoute?: "POST /v1/systemone";
  apiKey: string;
  endpointKey?: string;
  keysSchema: z.ZodType;
  enabledSince: Instant;
  blurb?: string;
  parameterConstraints?: ParameterConstraints;
  optionalKeys?: string[];
  authFlow?: "api-key" | "oauth-device";
  restrictedToFeatureKeys?: readonly string[];
  deprecated?: { replacedBy: string };
  /**
   * Regex sources naming this provider's models allowed to run a Langy
   * conversation with permission checks skipped locally (ADR-129), matched
   * against the bare model id anchored at the start; overridable per row.
   */
  langySkipPermissionsModels: readonly string[];
};

/**
 * OpenAI's frontier models and everything that follows them. Three sources, because the naming
 * has three shapes: the two named 5.6 releases, the 5.x line from 5.7 up, and the whole-number
 * lines from 6 up. The lookahead drops the small and cheap variants of a trusted line.
 */
const OPENAI_SKIP_PERMISSIONS_MODELS = [
  String.raw`^gpt-5\.6-(terra|sol)$`,
  String.raw`^gpt-5\.([7-9]|\d{2,})(?!.*-(luna|mini|nano))`,
  String.raw`^gpt-([6-9]|\d{2,})(?!.*-(luna|mini|nano))`,
] as const;

/** Anthropic's Opus and Fable lines from version five on. */
const ANTHROPIC_SKIP_PERMISSIONS_MODELS = [
  String.raw`^claude-(opus|fable)-([5-9]|\d{2,})`,
] as const;

/**
 * The default for a provider whose models are not vouched for. Every provider other than OpenAI
 * and Anthropic carries this, so the skip toggle stays off until an operator names the models.
 */
const NO_SKIP_PERMISSIONS_MODELS: readonly string[] = [];

/** The portable value rendered by the Model Provider settings editor. */
export type ModelProviderEditorValue = {
  id?: string;
  organizationId?: string | null;
  provider: string;
  name?: string;
  routingHandle?: string | null;
  enabled: boolean;
  customKeys?: Record<string, unknown> | null;
  extraHeaders?: { key: string; value: string }[] | null;
  customModels?: CustomModelEntry[] | null;
  customEmbeddingsModels?: CustomModelEntry[] | null;
  deploymentMapping?: Record<string, string> | null;
  rateLimitRpm?: number | null;
  rateLimitTpm?: number | null;
  rateLimitRpd?: number | null;
  rotationPolicy?: "MANUAL";
  providerConfig?: unknown;
  fallbackPriorityGlobal?: number | null;
  /**
   * The operator's own list of models allowed to skip Langy's permission checks, as regular
   * expression sources. Null or absent means the provider's registry default applies.
   */
  langySkipPermissionsModels?: string[] | null;
  /**
   * The bare model ids the provider's own model list answered with, or null when it was not
   * asked or did not answer. A picker then offers only catalogue ids this list carries.
   */
  servedModels?: string[] | null;
  // Nullable like every other stored column on this row: the wire always
  // carries the key, and null is "no health check has recorded a verdict".
  healthStatus?: "UNKNOWN" | "HEALTHY" | "DEGRADED" | "CIRCUIT_OPEN" | null;
  // ISO 8601 strings: this type is only ever read off the wire, and nothing
  // transforms the wire, so an instant arrives as text.
  circuitOpenedAt?: string | null;
  lastHealthCheckAt?: string | null;
  disabledAt?: string | null;
  models?: string[] | null;
  embeddingsModels?: string[] | null;
  disabledByDefault?: boolean;
  isSystem?: boolean;
  embeddingsUnsupported?: boolean;
  scopes?: ModelProviderScope[];
  scopeType?: ModelProviderScope["scopeType"];
  scopeId?: string;
};

export const ELEVENLABS_HOST_SUFFIX = "elevenlabs.io";

/** The only hosts the dev loopback switch admits; exact names, so nothing resolves elsewhere. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

/**
 * The one rule for where an ElevenLabs call may go: `secure` on elevenlabs.io, or, only with the
 * dev switch (VOICE_UNSAFE_ALLOW_LOOPBACK_PROVIDERS), a loopback host with an explicit port.
 */
export function isAllowedElevenLabsUrl({
  url,
  secure,
  allowLoopback,
}: {
  url: string;
  secure: "https:" | "wss:";
  allowLoopback: boolean;
}): boolean {
  // No userinfo, no brackets, no backslashes: an authority this strict parses one way only.
  const match = /^([a-z]+:)\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#]|$)/i.exec(url.trim());
  if (!match) return false;
  const [, rawScheme = "", rawHost = "", port] = match;
  const scheme = rawScheme.toLowerCase();
  const host = rawHost.toLowerCase();

  const onElevenLabs =
    host === ELEVENLABS_HOST_SUFFIX || host.endsWith(`.${ELEVENLABS_HOST_SUFFIX}`);
  if (scheme === secure && onElevenLabs) return true;

  const insecure = secure === "https:" ? "http:" : "ws:";
  const loopbackScheme = scheme === secure || scheme === insecure;
  return allowLoopback && loopbackScheme && LOOPBACK_HOSTS.has(host) && port !== undefined;
}

/** The base-URL key, refined by the one rule; the switch is fixed when the schema is built. */
function elevenLabsBaseUrlKey({ allowLoopback }: { allowLoopback: boolean }) {
  return z
    .string()
    .nullable()
    .optional()
    .refine(
      (value) =>
        !value?.trim() || isAllowedElevenLabsUrl({ url: value, secure: "https:", allowLoopback }),
      {
        message:
          "must be an https URL on elevenlabs.io, for example https://api.elevenlabs.io or a residency host such as https://api.eu.residency.elevenlabs.io",
      },
    );
}

/** ElevenLabs' credential keys as the registry holds them: never the dev switch. */
const elevenLabsKeysSchemaDefinition = z.object({
  ELEVENLABS_API_KEY: z.string().min(1),
  ELEVENLABS_WEBHOOK_SECRET: z.string().nullable().optional(),
  ELEVENLABS_BASE_URL: elevenLabsBaseUrlKey({ allowLoopback: false }),
});
export interface ElevenLabsKeysSchema extends Named<typeof elevenLabsKeysSchemaDefinition> {}
export const elevenLabsKeysSchema: ElevenLabsKeysSchema = elevenLabsKeysSchemaDefinition;

/** The dev storage seed's form, admitting voicesim's loopback URL; nothing else parses with it. */
const elevenLabsLoopbackKeysSchemaDefinition = z.object({
  ...elevenLabsKeysSchema.shape,
  ELEVENLABS_BASE_URL: elevenLabsBaseUrlKey({ allowLoopback: true }),
});
export interface ElevenLabsLoopbackKeysSchema extends Named<
  typeof elevenLabsLoopbackKeysSchemaDefinition
> {}
export const elevenLabsLoopbackKeysSchema: ElevenLabsLoopbackKeysSchema =
  elevenLabsLoopbackKeysSchemaDefinition;

export const modelProviders = {
  custom: {
    name: "Custom (OpenAI-compatible)",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "CUSTOM_API_KEY",
    endpointKey: "CUSTOM_BASE_URL",
    keysSchema: z.object({
      CUSTOM_API_KEY: z.string().nullable().optional(),
      CUSTOM_BASE_URL: z
        .string()
        .nullable()
        .optional()
        .refine((value) => !value?.trim() || z.url().validate(value.trim()), {
          message: "must be a full URL, for example https://inference.acme.internal/v1",
        }),
    }),
    optionalKeys: ["CUSTOM_API_KEY"],
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
    blurb:
      "Use this option for LiteLLM proxy, self-hosted vLLM or any other model providers that supports the /chat/completions endpoint.",
  },
  openai_codex: {
    name: "Codex (OpenAI account)",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "CODEX_ACCESS_TOKEN",
    keysSchema: codexTokenKeysSchema,
    authFlow: "oauth-device",
    restrictedToFeatureKeys: CODEX_ALLOWED_FEATURE_KEYS,
    enabledSince: Temporal.Instant.from("2026-07-20T00:00:00Z"),
    blurb:
      "Sign in with your OpenAI account and Langy runs on your ChatGPT plan. Serves the coding-assistant surfaces only.",
  },
  openai: {
    name: "OpenAI",
    type: "llm",
    langySkipPermissionsModels: OPENAI_SKIP_PERMISSIONS_MODELS,
    apiKey: "OPENAI_API_KEY",
    endpointKey: "OPENAI_BASE_URL",
    keysSchema: z
      .object({
        OPENAI_API_KEY: z.string().nullable().optional(),
        OPENAI_BASE_URL: z.string().nullable().optional(),
      })
      .superRefine((data, context) => {
        const hasApiKey = Boolean(data.OPENAI_API_KEY?.trim());
        const hasBaseUrl = Boolean(data.OPENAI_BASE_URL?.trim());
        if (!hasApiKey && !hasBaseUrl) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Add an API key, or a base URL if your endpoint does not need one.",
          });
        }
      }),
    optionalKeys: ["OPENAI_BASE_URL"],
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  anthropic: {
    name: "Anthropic",
    type: "llm",
    langySkipPermissionsModels: ANTHROPIC_SKIP_PERMISSIONS_MODELS,
    apiKey: "ANTHROPIC_API_KEY",
    endpointKey: "ANTHROPIC_BASE_URL",
    keysSchema: z
      .object({
        ANTHROPIC_API_KEY: z.string().nullable().optional(),
        ANTHROPIC_BASE_URL: z.string().nullable().optional(),
      })
      .superRefine((data, context) => {
        const hasApiKey = Boolean(data.ANTHROPIC_API_KEY?.trim());
        const hasBaseUrl = Boolean(data.ANTHROPIC_BASE_URL?.trim());
        if (!hasApiKey && !hasBaseUrl) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Add an API key, or a base URL if your endpoint does not need one.",
          });
        }
      }),
    optionalKeys: ["ANTHROPIC_BASE_URL"],
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
    parameterConstraints: { temperature: { min: 0, max: 1 } },
  },
  gemini: {
    name: "Gemini",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "GEMINI_API_KEY",
    keysSchema: z
      .object({
        GEMINI_API_KEY: z.string().min(1),
        GEMINI_PROJECT: z.string().trim().nullable().optional(),
        GEMINI_LOCATION: z.string().trim().nullable().optional(),
      })
      .superRefine((data, context) => {
        if (Boolean(data.GEMINI_PROJECT) === Boolean(data.GEMINI_LOCATION)) {
          return;
        }

        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: data.GEMINI_PROJECT ? ["GEMINI_LOCATION"] : ["GEMINI_PROJECT"],
          message:
            "Fill in both the project and the location, or leave both empty for an AI Studio key.",
        });
      }),
    optionalKeys: ["GEMINI_PROJECT", "GEMINI_LOCATION"],
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  google_agent_platform: {
    name: "Google Agent Platform",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "GOOGLE_AGENT_PLATFORM_API_KEY",
    keysSchema: z.object({
      GOOGLE_AGENT_PLATFORM_API_KEY: z.string().min(1),
      GOOGLE_AGENT_PLATFORM_PROJECT: z.string().min(1),
      GOOGLE_AGENT_PLATFORM_LOCATION: z.string().min(1),
    }),
    enabledSince: Temporal.Instant.from("2026-07-29T00:00:00Z"),
    deprecated: { replacedBy: "gemini" },
  },
  elevenlabs: {
    name: "ElevenLabs",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "ELEVENLABS_API_KEY",
    endpointKey: "ELEVENLABS_BASE_URL",
    keysSchema: elevenLabsKeysSchema,
    optionalKeys: ["ELEVENLABS_WEBHOOK_SECRET", "ELEVENLABS_BASE_URL"],
    enabledSince: Temporal.Instant.from("2026-07-25T00:00:00Z"),
    blurb: "Voice models for lifelike text to speech and accurate transcription.",
  },
  twilio: {
    name: "Twilio",
    // A credential container with no chat models: `safety` keeps it out of selectors and dispatch.
    type: "safety",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "TWILIO_AUTH_TOKEN",
    endpointKey: undefined,
    keysSchema: z.object({
      TWILIO_ACCOUNT_SID: z.string().min(1),
      TWILIO_AUTH_TOKEN: z.string().min(1),
      TWILIO_FROM_NUMBER: z.string().regex(E164_PHONE_PATTERN, {
        message: "Enter the number in E.164 form, like +14155550123",
      }),
    }),
    optionalKeys: [],
    enabledSince: Temporal.Instant.from("2026-09-10T00:00:00Z"),
    blurb: "Dial phone-target voice agents from your Twilio account.",
  },
  azure: {
    name: "Azure OpenAI",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "AZURE_OPENAI_API_KEY",
    endpointKey: "AZURE_OPENAI_ENDPOINT",
    keysSchema: z
      .object({
        AZURE_OPENAI_API_KEY: z.string().nullable().optional(),
        AZURE_OPENAI_ENDPOINT: z.string().nullable().optional(),
        AZURE_OPENAI_API_VERSION: z.string().nullable().optional(),
        AZURE_API_GATEWAY_BASE_URL: z.string().nullable().optional(),
        AZURE_API_GATEWAY_VERSION: z.string().nullable().optional(),
        // Deployment names for the Instant Evals decision models; unset, the model's own name.
        AZURE_OPENAI_DECISIONS_DEPLOYMENT: z.string().nullable().optional(),
        AZURE_DECISION_1_DEPLOYMENT: z.string().nullable().optional(),
      })
      .passthrough(),
    optionalKeys: [
      "AZURE_OPENAI_API_VERSION",
      "AZURE_API_GATEWAY_VERSION",
      "AZURE_OPENAI_DECISIONS_DEPLOYMENT",
      "AZURE_DECISION_1_DEPLOYMENT",
    ],
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  bedrock: {
    name: "Bedrock",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "AWS_ACCESS_KEY_ID",
    keysSchema: z.object({
      AWS_ACCESS_KEY_ID: z.string().trim().min(1),
      AWS_SECRET_ACCESS_KEY: z.string().trim().min(1),
      AWS_REGION_NAME: z.string().nullable().optional(),
    }),
    optionalKeys: [],
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  vertex_ai: {
    name: "Vertex AI",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "GOOGLE_APPLICATION_CREDENTIALS",
    keysSchema: z.object({
      GOOGLE_APPLICATION_CREDENTIALS: z.string().min(1).refine(isServiceAccountKey, {
        message: 'Paste the service account key JSON from Google Cloud ("type": "service_account")',
      }),
      VERTEXAI_PROJECT: googleProjectSchema,
      VERTEXAI_LOCATION: googleLocationSchema,
    }),
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  deepseek: {
    name: "DeepSeek",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "DEEPSEEK_API_KEY",
    keysSchema: z.object({ DEEPSEEK_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  xai: {
    name: "xAI",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "XAI_API_KEY",
    keysSchema: z.object({ XAI_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2024-11-01T00:00:00Z"),
  },
  cerebras: {
    name: "Cerebras",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "CEREBRAS_API_KEY",
    keysSchema: z.object({ CEREBRAS_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2024-06-01T00:00:00Z"),
  },
  doubleword: {
    name: "Doubleword",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "DOUBLEWORD_API_KEY",
    keysSchema: z.object({ DOUBLEWORD_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-10-01T00:00:00Z"),
  },
  groq: {
    name: "Groq",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "GROQ_API_KEY",
    keysSchema: z.object({ GROQ_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2023-01-01T00:00:00Z"),
  },
  mistral: {
    name: "Mistral",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "MISTRAL_API_KEY",
    endpointKey: "MISTRAL_BASE_URL",
    keysSchema: z.object({
      MISTRAL_API_KEY: z.string().min(1),
      MISTRAL_BASE_URL: z.string().nullable().optional(),
    }),
    optionalKeys: ["MISTRAL_BASE_URL"],
    enabledSince: Temporal.Instant.from("2026-12-22T00:00:00Z"),
    blurb: "Calls go to Mistral's EU endpoint, api.eu.mistral.ai, unless you set another base URL.",
  },
  voyage: {
    name: "Voyage AI",
    type: "llm",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "VOYAGE_API_KEY",
    keysSchema: z.object({ VOYAGE_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-05-18T00:00:00Z"),
  },
  inception: {
    name: "Inception",
    type: "decision",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "INCEPTION_API_KEY",
    keysSchema: z.object({ INCEPTION_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-10-19T00:00:00Z"),
    blurb:
      "Mercury Decide, a decision model Instant Evals can run on. Your account is billed directly by Inception.",
  },
  perplexity: {
    name: "Perplexity",
    type: "decision",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "PERPLEXITY_API_KEY",
    keysSchema: z.object({ PERPLEXITY_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-10-19T00:00:00Z"),
    blurb:
      "Perplexity's decision model, which Instant Evals can run on. Your account is billed directly by Perplexity.",
  },
  cloudflare: {
    name: "Cloudflare Workers AI",
    type: "decision",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "CLOUDFLARE_API_TOKEN",
    keysSchema: z.object({
      CLOUDFLARE_ACCOUNT_ID: z.string().min(1),
      CLOUDFLARE_API_TOKEN: z.string().min(1),
    }),
    enabledSince: Temporal.Instant.from("2026-10-19T00:00:00Z"),
    blurb:
      "Clef and Clef Flash, decision models Instant Evals can run on. Your account is billed directly by Cloudflare.",
  },
  typesafe: {
    name: "TypeSafe",
    type: "decision",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    gatewayRoute: "POST /v1/systemone",
    apiKey: "TYPESAFE_API_KEY",
    keysSchema: z.object({ TYPESAFE_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-11-02T00:00:00Z"),
    blurb:
      "Jev, a decision model Instant Evals can run on. Your account is billed directly by TypeSafe.",
  },
  openrouter: {
    name: "OpenRouter",
    type: "decision",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "OPENROUTER_API_KEY",
    keysSchema: z.object({ OPENROUTER_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-11-02T00:00:00Z"),
    blurb:
      "Jev, Microsoft Decision 1 and Liquid d1.1, decision models Instant Evals can run on. Your account is billed directly by OpenRouter.",
  },
  fireworks: {
    name: "Fireworks",
    type: "decision",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "FIREWORKS_API_KEY",
    keysSchema: z.object({ FIREWORKS_API_KEY: z.string().min(1) }),
    enabledSince: Temporal.Instant.from("2026-11-02T00:00:00Z"),
    blurb:
      "Rune, a decision model Instant Evals can run on. Your account is billed directly by Fireworks.",
  },
  azure_safety: {
    name: "Azure Safety",
    type: "safety",
    langySkipPermissionsModels: NO_SKIP_PERMISSIONS_MODELS,
    apiKey: "AZURE_CONTENT_SAFETY_KEY",
    endpointKey: "AZURE_CONTENT_SAFETY_ENDPOINT",
    keysSchema: z.object({
      AZURE_CONTENT_SAFETY_ENDPOINT: z.string().url(),
      AZURE_CONTENT_SAFETY_KEY: z.string().min(1),
    }),
    enabledSince: Temporal.Instant.from("2026-04-10T00:00:00Z"),
    blurb:
      "Azure Content Safety for content moderation, prompt injection, and jailbreak detection. Your subscription is billed directly by Microsoft.",
  },
} satisfies Record<string, ModelProviderDefinition>;

export function findModelProviderDefinition(provider: string): ModelProviderDefinition | null {
  const registry: Record<string, ModelProviderDefinition> = modelProviders;
  return Object.hasOwn(registry, provider) ? (registry[provider] ?? null) : null;
}

export function isDispatchableProvider(providerId: string): boolean {
  return (
    isChatProvider(providerId) ||
    findModelProviderDefinition(providerId)?.gatewayRoute !== undefined
  );
}

/** A provider that serves chat models: what a model picker or a snippet may name. */
export function isChatProvider(providerId: string): boolean {
  const definition = findModelProviderDefinition(providerId);
  return !definition || definition.type === "llm";
}

export function findProviderDeprecation(provider: string): { replacedBy: string }[] {
  const deprecated = (
    modelProviders[provider as keyof typeof modelProviders] as ModelProviderDefinition | undefined
  )?.deprecated;
  return deprecated ? [deprecated] : [];
}

export function pickParameterConstraints(modelId: string): ParameterConstraints | undefined {
  const provider = modelId.split("/")[0];
  if (!provider) {
    return undefined;
  }

  const definition = modelProviders[provider as keyof typeof modelProviders] as
    | ModelProviderDefinition
    | undefined;
  return definition?.parameterConstraints;
}

/** Whether a stored deployment mapping names a deployment for a model. */
export type DeploymentMappingLookup = { kind: "mapped"; deployment: string } | { kind: "unmapped" };

/**
 * The deployment a stored mapping names for a model, keyed bare (`gpt-4o`) or
 * qualified (`azure/gpt-4o`). Execution and the guided probe both read it here.
 */
export function lookUpMappedDeployment({
  deploymentMapping,
  qualifiedModel,
}: {
  deploymentMapping: Record<string, string> | null | undefined;
  qualifiedModel: string;
}): DeploymentMappingLookup {
  const bareModel = qualifiedModel.split("/").slice(1).join("/");
  const deployment = deploymentMapping?.[bareModel] ?? deploymentMapping?.[qualifiedModel];
  return deployment ? { kind: "mapped", deployment } : { kind: "unmapped" };
}

/** Whether a mapping sends any model, by bare or qualified id, to a deployment named otherwise. */
export function hasDeploymentNamedOtherwise({
  deploymentMapping,
}: {
  deploymentMapping: unknown;
}): boolean {
  const entries = Object.entries(deploymentMapping ?? {}) as [string, unknown][];
  return entries.some(
    ([model, deployment]) =>
      typeof deployment === "string" &&
      deployment !== "" &&
      deployment !== model &&
      deployment !== model.split("/").slice(1).join("/"),
  );
}

/** A Google Cloud service account key, not an OAuth client file; `token_uri` is optional. */
const serviceAccountKeySchema = z.object({
  type: z.literal("service_account"),
  token_uri: z
    .enum(["https://oauth2.googleapis.com/token", "https://accounts.google.com/o/oauth2/token"])
    .optional(),
  installed: z.never().optional(),
  web: z.never().optional(),
});

export function isServiceAccountKey(value: string): boolean {
  try {
    return serviceAccountKeySchema.validate(JSON.parse(value));
  } catch {
    return false;
  }
}
