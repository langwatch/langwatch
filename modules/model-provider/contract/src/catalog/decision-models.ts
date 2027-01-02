/**
 * The decision models the Instant Evals column may hold (ADR-182 decision 2): the hosted, metered
 * LangWatch Instant (preview), then own-key models behind the own-decision-model flag. Ids read
 * `<provider>/decisions:<model>` so none collides with a chat model of the same name.
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { ModelRole } from "./model-feature-registry.ts";

/** The hosted default's current id, the decision model alone. */
export const LANGWATCH_DECISION_MODEL_ID = "langwatch/instant-preview";

/** The hosted judge router (ADR-190): an LLM judge picks it where the router flag is on. */
export const LANGWATCH_EVALS_MODEL_ID = "langwatch/evals-preview";

/**
 * LangWatch's hosted scenario judge. Not a decision model: it sits in LANGWATCH_DECISION_PREVIEWS
 * only for its label and the column it fills. Only the Judge column and a scenario's or suite's
 * judge may hold it.
 */
export const LANGWATCH_JUDGE_MODEL_ID = "langwatch/judge-preview";

export function isLangWatchJudgeModelId(id: string): boolean {
  return id === LANGWATCH_JUDGE_MODEL_ID;
}

/** The one feature the model serves: the scenario judge, and so the Judge column that feeds it. */
export const LANGWATCH_JUDGE_FEATURE_KEY = "scenarios.judge";

/** Whether a config about to be stored newly picks LangWatch Judge (preview) under any key. */
export function picksLangWatchJudgeModel({
  config,
  stored = {},
}: {
  config: Readonly<Record<string, string>>;
  /** What the config held before; a value kept as it was is not a new pick. */
  stored?: Readonly<Record<string, string>>;
}): boolean {
  return Object.entries(config).some(
    ([key, model]) => isLangWatchJudgeModelId(model) && stored[key] !== model,
  );
}

/**
 * LangWatch's earlier public id. The evaluator drawer and the upgrade still store it on a judge,
 * which is routed where the router flag is on (ADR-182, amendments 2026-11-23 and 2026-12-31).
 */
export const LANGWATCH_WRITTEN_MODEL_ID = "langwatch/instant-evals";

/** That earlier id, read wherever a stored or sent id is read. Pickers never list it. */
export const LEGACY_LANGWATCH_MODEL_IDS: Readonly<Record<string, string>> = {
  [LANGWATCH_WRITTEN_MODEL_ID]: LANGWATCH_DECISION_MODEL_ID,
};

/** The current id of a model: a legacy LangWatch id reads as its new one, any other id as is. */
export function canonicalModelId(id: string): string {
  return Object.hasOwn(LEGACY_LANGWATCH_MODEL_IDS, id) ? LEGACY_LANGWATCH_MODEL_IDS[id]! : id;
}

/**
 * Whether an LLM judge naming this id goes through the judge router where its flag is on: Evals
 * Preview, and the written id, which was routed before LangWatch Instant (preview) split from it.
 */
export function isJudgeRoutedModelId(id: string): boolean {
  return id === LANGWATCH_EVALS_MODEL_ID || id === LANGWATCH_WRITTEN_MODEL_ID;
}

/**
 * The id an LLM judge's picker shows for a stored one. A hosted id reads as the id the picker
 * offers (LangWatch Evals where the router flag is on, else LangWatch Instant), except LangWatch
 * Instant itself, which is never sent the llm_judge route and so keeps its own name.
 */
export function judgeShownModelIdOf({
  id,
  isJudgeRouted,
}: {
  id: string;
  isJudgeRouted: boolean;
}): string {
  if (!isLangWatchDecisionModelId(id)) return id;
  if (isJudgeRouted && !isJudgeRoutedModelId(id)) return LANGWATCH_DECISION_MODEL_ID;
  return LANGWATCH_WRITTEN_MODEL_ID;
}

/** Whether a LangWatch hosted model may fill this Default models column, from its `fills`. */
export function isLangWatchModelFillingRole(id: string, role: ModelRole): boolean {
  const canonical = canonicalModelId(id);
  return LANGWATCH_DECISION_PREVIEWS.some(
    (preview) => preview.id === canonical && preview.fills.includes(role),
  );
}

/** The LangWatch hosted models that fill a Default models column, in catalogue order. */
export function langWatchModelsFillingRole(role: ModelRole): LangWatchDecisionPreview[] {
  return LANGWATCH_DECISION_PREVIEWS.filter((preview) => preview.fills.includes(role));
}

/** The line each of LangWatch's judge models shows wherever it is picked or listed. */
export const LANGWATCH_MODEL_CLAIMS = {
  instant: "Optimized for search and quick classification",
  evals: "Optimized for evals",
  judge: "Optimized for scenario judge",
} as const;

const INSTANT_PREVIEW = {
  label: "LangWatch Instant (preview)",
  description: LANGWATCH_MODEL_CLAIMS.instant,
} as const;
const EVALS_PREVIEW = {
  label: "LangWatch Evals (preview)",
  description: LANGWATCH_MODEL_CLAIMS.evals,
} as const;
const JUDGE_PREVIEW = {
  label: "LangWatch Judge (preview)",
  description: LANGWATCH_MODEL_CLAIMS.judge,
} as const;

/** One of LangWatch's own decision models, with the line it sells by. */
export type LangWatchDecisionPreview = Readonly<{
  id: string;
  label: string;
  description: string;
  /** The Default models columns it can fill; empty while it is not hosted yet. */
  fills: readonly ModelRole[];
  /** Picked only on an LLM judge, where the judge router flag is on; no column lists it. */
  isJudgeRouter?: true;
}>;

/**
 * LangWatch's own hosted models and the Default models column each fills: Instant (preview) fills
 * Instant Evals, Evals (preview) is for LLM judges only, Judge (preview) fills Judge. The Instant
 * Evals and Judge pickers list what fills their column, so a new pick is a column added here.
 */
export const LANGWATCH_DECISION_PREVIEWS: readonly LangWatchDecisionPreview[] = [
  { id: LANGWATCH_DECISION_MODEL_ID, ...INSTANT_PREVIEW, fills: ["INSTANT_EVALS"] },
  { id: LANGWATCH_EVALS_MODEL_ID, ...EVALS_PREVIEW, fills: [], isJudgeRouter: true },
  {
    id: LANGWATCH_JUDGE_MODEL_ID,
    ...JUDGE_PREVIEW,
    // The Judge pickers list it from this, where the judge preview flag is on.
    fills: ["JUDGE"],
  },
];

/** LangWatch's own PII model, sold per character on the gateway (ADR-201 prices it). */
export const LANGWATCH_PII_MODEL_ID = "langwatch/pii-redaction-1";

/**
 * One step of a tiered listed price: the rate for a call with fewer than `belowInputTokens`
 * input tokens; a call of exactly that many pays the next step. The last step has no bound.
 */
const langWatchHostedPriceTierSchema = z.object({
  belowInputTokens: z.number().int().positive().optional(),
  inputUsdPer1M: z.number().nonnegative(),
  /** The judge route pricing version this step's average was taken from. */
  routePricingVersion: z.string().min(1).optional(),
  /** Listed ahead of its route pricing: the day calls start to be charged this step. */
  chargedFrom: z.iso.date().optional(),
});

/** Each step names where it comes from, at most one source, and the price names none for all. */
function isSourcedPerTier({
  tiers,
  isAverage,
  routePricingVersion,
}: {
  tiers: readonly z.infer<typeof langWatchHostedPriceTierSchema>[];
  isAverage: boolean;
  routePricingVersion: string | undefined;
}): boolean {
  return (
    routePricingVersion === undefined &&
    tiers.every((tier) => {
      const sources = [tier.routePricingVersion, tier.chargedFrom].filter(Boolean).length;
      return isAverage ? sources === 1 : sources <= 1;
    })
  );
}

/** Bounded steps rising to one unbounded step, the first at the headline input price. */
function isWellFormedTiers({
  tiers,
  inputUsdPer1M,
}: {
  tiers: readonly z.infer<typeof langWatchHostedPriceTierSchema>[];
  inputUsdPer1M: number;
}): boolean {
  const bounds = tiers.slice(0, -1).map((tier) => tier.belowInputTokens);
  return (
    tiers.length >= 2 &&
    tiers[0]!.inputUsdPer1M === inputUsdPer1M &&
    tiers.at(-1)!.belowInputTokens === undefined &&
    bounds.every((bound, index) => bound !== undefined && bound > (bounds[index - 1] ?? 0))
  );
}

/** A listed price: per 1M tokens, or per 1M characters for the PII model. */
const langWatchHostedListedPriceSchemaDefinition = z.discriminatedUnion("unit", [
  z
    .object({
      unit: z.literal("tokens"),
      /** The input price; with tiers, the first tier's. */
      inputUsdPer1M: z.number().nonnegative(),
      /** 0 where the input price includes the output. */
      outputUsdPer1M: z.number().nonnegative(),
      /** An average of the per-call charge, which is what a call is billed. */
      isAverage: z.boolean(),
      /** The judge route pricing version an average was taken from; with tiers, on each tier. */
      routePricingVersion: z.string().min(1).optional(),
      /** Prices by a call's input size; the gateway reads none yet, so it refuses them. */
      tiers: z.array(langWatchHostedPriceTierSchema).readonly().optional(),
    })
    .refine(
      ({ tiers, inputUsdPer1M }) =>
        tiers === undefined || isWellFormedTiers({ tiers, inputUsdPer1M }),
      {
        path: ["tiers"],
        message: "tiers must rise to one unbounded tier, the first at inputUsdPer1M",
      },
    )
    .refine(
      ({ tiers, isAverage, routePricingVersion }) =>
        tiers === undefined || isSourcedPerTier({ tiers, isAverage, routePricingVersion }),
      {
        path: ["tiers"],
        message:
          "a tiered price names its route pricing version or chargedFrom day per tier, never once for all",
      },
    ),
  z.object({ unit: z.literal("characters"), usdPer1M: z.number().nonnegative() }),
]);
export interface LangWatchHostedListedPriceSchema extends Named<
  typeof langWatchHostedListedPriceSchemaDefinition
> {}
export const langWatchHostedListedPriceSchema: LangWatchHostedListedPriceSchema =
  langWatchHostedListedPriceSchemaDefinition;
export type LangWatchHostedListedPrice = Readonly<z.infer<typeof langWatchHostedListedPriceSchema>>;

/** One of the four models LangWatch hosts, as the model list, the docs and the pickers read it. */
export type LangWatchHostedModel = Readonly<{
  id: string;
  label: string;
  description: string;
  aliases: readonly string[];
  job: "instant" | "evals" | "judge" | "pii";
  /** Reachable by a public gateway call. */
  offeredOnGateway: boolean;
  listedPrice: LangWatchHostedListedPrice;
}>;

/**
 * The judge route pricing the Evals average and Judge's under-8,000 step were taken from. The
 * live route pricing is deployment config (INSTANT_EVAL_JUDGE_PRICING); re-take the averages
 * when its version moves.
 */
export const LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION = "2026-11-27.prod-1";

/**
 * Evals and Judge: what a typical call is charged, or will be from a step's chargedFrom day
 * (cost x 1.3, ADR-190), not a rate.
 */
const JUDGE_LISTED_PRICE_BASE = { unit: "tokens", outputUsdPer1M: 0, isAverage: true } as const;

/** Evals: one input price, output included. */
const EVALS_LISTED_PRICE = {
  ...JUDGE_LISTED_PRICE_BASE,
  inputUsdPer1M: 0.37,
  routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
} as const;

/**
 * Judge: under 8,000 input tokens, the route pricing average. From 8,000, 1.57 is listed ahead
 * of 1 January: until then such a call is charged less (real cost x 1.3), so that step names
 * the day, not the route pricing version.
 */
const JUDGE_LISTED_PRICE = {
  ...JUDGE_LISTED_PRICE_BASE,
  inputUsdPer1M: 0.24,
  tiers: [
    {
      belowInputTokens: 8000,
      inputUsdPer1M: 0.24,
      routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
    },
    { inputUsdPer1M: 1.57, chargedFrom: "2027-01-01" },
  ],
} as const;

/**
 * The four LangWatch models, in catalogue order, with their reviewed listed prices. Instant and
 * PII equal the charge; tests in instant-eval-judge and data-privacy pin them to it.
 */
export const LANGWATCH_HOSTED_MODELS: readonly LangWatchHostedModel[] = [
  {
    id: LANGWATCH_DECISION_MODEL_ID,
    ...INSTANT_PREVIEW,
    aliases: [LANGWATCH_WRITTEN_MODEL_ID],
    job: "instant",
    offeredOnGateway: true,
    listedPrice: { unit: "tokens", inputUsdPer1M: 0.0546, outputUsdPer1M: 0, isAverage: false },
  },
  {
    id: LANGWATCH_EVALS_MODEL_ID,
    ...EVALS_PREVIEW,
    aliases: [],
    job: "evals",
    offeredOnGateway: true,
    listedPrice: EVALS_LISTED_PRICE,
  },
  {
    id: LANGWATCH_JUDGE_MODEL_ID,
    ...JUDGE_PREVIEW,
    aliases: [],
    job: "judge",
    offeredOnGateway: true,
    listedPrice: JUDGE_LISTED_PRICE,
  },
  {
    id: LANGWATCH_PII_MODEL_ID,
    label: "PII Redaction 1",
    description: "Finds and masks personal data",
    aliases: [],
    job: "pii",
    offeredOnGateway: true,
    listedPrice: { unit: "characters", usdPer1M: 0.5 },
  },
];

/** The hosted model an id or one of its aliases names. */
export function findLangWatchHostedModel(id: string): LangWatchHostedModel | undefined {
  return LANGWATCH_HOSTED_MODELS.find((model) => model.id === id || model.aliases.includes(id));
}

/**
 * What a typical call to a hosted model is listed at, by its input size. Only a model of
 * LangWatch's that is priced by the token has such a price.
 */
export function getLangWatchListedCallUsd({
  id,
  inputTokens,
}: {
  id: string;
  inputTokens: number;
}): number {
  const price = findLangWatchHostedModel(id)?.listedPrice;
  if (price?.unit !== "tokens") throw new Error(`${id} is not listed at a price per token`);
  const tier = price.tiers?.find(
    ({ belowInputTokens }) => belowInputTokens === undefined || inputTokens < belowInputTokens,
  );
  return (inputTokens * (tier ?? price).inputUsdPer1M) / 1_000_000;
}

/** The one feature the `INSTANT_EVALS` role carries. */
export const INSTANT_EVAL_DECISION_FEATURE_KEY = "instant_eval.judge";

/**
 * The request shapes the Instant Evals judge speaks, one channel each (ADR-182 decision 8).
 * `jev` is the System One body (Jev, Inception, Perplexity, Microsoft-Decision-1, OpenRouter);
 * `cloudflare_jev` unwraps Cloudflare's `result`; `gemini_decisions` sends `input`, not `state`.
 */
export const DECISION_MODEL_WIRES = [
  "openai_decisions",
  "jev",
  "cloudflare_jev",
  "gemini_decisions",
] as const;
export type DecisionModelWire = (typeof DECISION_MODEL_WIRES)[number];

/** How the key travels: `Authorization: Bearer`, Azure's `api-key` or Google's `x-goog-api-key`. */
export const DECISION_MODEL_AUTH_HEADERS = ["bearer", "api_key", "goog_api_key"] as const;
export type DecisionModelAuthHeader = (typeof DECISION_MODEL_AUTH_HEADERS)[number];

/**
 * One `{name}` in an endpoint, filled from a provider row field. `value` sends the field as it
 * is, URL-encoded; `azure_resource` reads the resource name from an Azure endpoint URL and
 * refuses any host that is not Azure's (ADR-182 decision 5, revised 2026-11-02).
 */
export type DecisionEndpointParam = Readonly<{ field: string; read: "value" | "azure_resource" }>;

export type DecisionModelEntry = Readonly<{
  id: string;
  /** The registry provider whose row holds the key; `langwatch` is the hosted classifier. */
  provider: string;
  /** The full name: provider, then model or API, so one model on two providers reads apart. */
  label: string;
  /**
   * A picker row's title when it differs from `label`; the row's provider icon names the
   * provider.
   */
  pickerLabel?: string;
  description: string;
  /** Absent for the hosted classifier, which the judge reaches through its own client. */
  wire?: DecisionModelWire;
  /** The model name sent in the request body. */
  providerModel?: string;
  /** A row field that, when set, replaces `providerModel`: an Azure deployment name. */
  providerModelField?: string;
  /** The URL template; each `{name}` is one of `endpointParams`. */
  endpoint?: string;
  endpointParams?: Readonly<Record<string, DecisionEndpointParam>>;
  /** Bearer when absent. */
  authHeader?: DecisionModelAuthHeader;
  /**
   * What the provider bills per million tokens, for spend rating where the AI gateway relays the
   * call (ADR-223 v19): the registry has no decision models, so it would rate them at zero.
   */
  gatewayPrice?: Readonly<{ usdPerMillionInputTokens: number; usdPerMillionOutputTokens: number }>;
  /** Not offered for a new pick: pickers leave it out, a judge already holding it still runs. */
  retired?: true;
}>;

const CLOUDFLARE_ACCOUNT = {
  accountId: { field: "CLOUDFLARE_ACCOUNT_ID", read: "value" },
} as const;
const AZURE_RESOURCE = {
  resource: { field: "AZURE_OPENAI_ENDPOINT", read: "azure_resource" },
} as const;
/** Google's paid tier: $0.10 per 1M input tokens, no output charge. */
const GEMINI_DECISION_GATEWAY_PRICE = {
  usdPerMillionInputTokens: 0.1,
  usdPerMillionOutputTokens: 0,
};
/**
 * Decision models the AI gateway relays that no picker offers, priced for spend
 * rating. `names` are what a call may name: the model, and the deployment names it usually gets.
 */
export const GATEWAY_ONLY_DECISION_MODELS: readonly Readonly<{
  provider: string;
  names: readonly string[];
  gatewayPrice: NonNullable<DecisionModelEntry["gatewayPrice"]>;
}>[] = [
  {
    provider: "azure",
    names: ["Microsoft-Decision-1.1", "microsoft-decision-1.1", "decision-1.1"],
    /** Azure's highest Data Zone price; a Global deployment costs 0.042. */
    gatewayPrice: { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
  },
];
/** OpenRouter's Decisions route takes the System One body; it is still under `/api/alpha`. */
const OPENROUTER_DECISIONS = "https://openrouter.ai/api/alpha/decisions";

export const DECISION_MODELS: readonly DecisionModelEntry[] = [
  {
    id: LANGWATCH_DECISION_MODEL_ID,
    provider: "langwatch",
    ...INSTANT_PREVIEW,
  },
  {
    id: LANGWATCH_EVALS_MODEL_ID,
    provider: "langwatch",
    ...EVALS_PREVIEW,
  },
  {
    id: "openai/decisions:gpt-6-luna",
    provider: "openai",
    label: "OpenAI Decisions",
    pickerLabel: "Decisions API",
    description: "OpenAI's Decisions API, on your OpenAI key.",
    wire: "openai_decisions",
    providerModel: "gpt-6-luna",
    endpoint: "https://api.openai.com/v1/decisions",
  },
  {
    id: "inception/decisions:mercury-decide",
    provider: "inception",
    label: "Inception Mercury Decide",
    description: "Inception's decision model, on your Inception key.",
    wire: "jev",
    providerModel: "mercury-decide",
    endpoint: "https://api.inceptionlabs.ai/v1/decisions",
  },
  {
    id: "perplexity/decisions:pplx-decider-v1.2",
    provider: "perplexity",
    label: "Perplexity Decider v1.2",
    description: "Perplexity's 27B decision model, on your Perplexity key.",
    wire: "jev",
    providerModel: "pplx-decider-v1.2",
    endpoint: "https://api.perplexity.ai/v1/decisions",
  },
  {
    id: "perplexity/decisions:pplx-decider-flash-v1.2",
    provider: "perplexity",
    label: "Perplexity Decider Flash v1.2",
    description: "Perplexity's faster 4B decision model, on your Perplexity key.",
    wire: "jev",
    providerModel: "pplx-decider-flash-v1.2",
    endpoint: "https://api.perplexity.ai/v1/decisions",
  },
  {
    id: "cloudflare/decisions:clef",
    provider: "cloudflare",
    label: "Cloudflare Clef",
    description: "Cloudflare Workers AI, on your Cloudflare account.",
    wire: "cloudflare_jev",
    providerModel: "clef",
    endpoint:
      "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/@cf/cloudflare/clef",
    endpointParams: CLOUDFLARE_ACCOUNT,
  },
  {
    id: "cloudflare/decisions:clef-flash",
    provider: "cloudflare",
    label: "Cloudflare Clef Flash",
    description: "The faster Clef, on your Cloudflare account.",
    wire: "cloudflare_jev",
    providerModel: "clef-flash",
    endpoint:
      "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/@cf/cloudflare/clef-flash",
    endpointParams: CLOUDFLARE_ACCOUNT,
  },
  {
    id: "typesafe/decisions:jev-1.14.0",
    provider: "typesafe",
    label: "TypeSafe Jev 1.14",
    description: "TypeSafe's Jev, on your TypeSafe key.",
    wire: "jev",
    providerModel: "jev-1.14.0",
    endpoint: "https://api.typesafe.ai/v1/systemone",
    gatewayPrice: { usdPerMillionInputTokens: 0.042, usdPerMillionOutputTokens: 0 },

    retired: true,
  },
  {
    id: "azure/decisions:gpt-6-luna",
    provider: "azure",
    label: "Azure OpenAI Decisions",
    pickerLabel: "Decisions API",
    description: "Azure OpenAI Decisions API, on your own Azure OpenAI resource.",
    wire: "openai_decisions",
    providerModel: "gpt-6-luna",
    providerModelField: "AZURE_OPENAI_DECISIONS_DEPLOYMENT",
    endpoint: "https://{resource}.openai.azure.com/openai/v1/decisions",
    endpointParams: AZURE_RESOURCE,
    authHeader: "api_key",
  },
  {
    id: "azure/decisions:microsoft-decision-1",
    provider: "azure",
    label: "Azure Microsoft Decision 1",
    description: "Microsoft's decision model on your own Azure AI Foundry resource.",
    wire: "jev",
    providerModel: "Microsoft-Decision-1",
    providerModelField: "AZURE_DECISION_1_DEPLOYMENT",
    endpoint: "https://{resource}.services.ai.azure.com/providers/microsoft/v1/systemone",
    endpointParams: AZURE_RESOURCE,
    authHeader: "api_key",
  },
  {
    id: "openrouter/decisions:typesafe/jev-1.14",
    provider: "openrouter",
    label: "OpenRouter Jev 1.14",
    description: "TypeSafe's Jev through OpenRouter, on your OpenRouter key.",
    wire: "jev",
    providerModel: "typesafe/jev-1.14",
    endpoint: OPENROUTER_DECISIONS,

    retired: true,
  },
  {
    id: "openrouter/decisions:microsoft/microsoft-decision-1",
    provider: "openrouter",
    label: "OpenRouter Microsoft Decision 1",
    description: "Microsoft's decision model through OpenRouter, on your OpenRouter key.",
    wire: "jev",
    providerModel: "microsoft/microsoft-decision-1",
    endpoint: OPENROUTER_DECISIONS,
  },
  {
    id: "openrouter/decisions:liquid/d1.1",
    provider: "openrouter",
    label: "OpenRouter Liquid d1.1",
    description: "Liquid AI's decision model through OpenRouter, on your OpenRouter key.",
    wire: "jev",
    providerModel: "liquid/d1.1",
    endpoint: OPENROUTER_DECISIONS,
  },
  {
    id: "gemini/decisions:gemini-decision-1",
    provider: "gemini",
    label: "Gemini Decision 1",
    description: "Google's Gemini Decisions API, on your AI Studio key.",
    wire: "gemini_decisions",
    providerModel: "gemini-decision-1",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
    authHeader: "goog_api_key",
    gatewayPrice: GEMINI_DECISION_GATEWAY_PRICE,
  },
  {
    id: "gemini/decisions:gemini-decision-2",
    provider: "gemini",
    label: "Gemini Decision 2",
    description: "Google's Gemini Decisions API, on your AI Studio key.",
    wire: "gemini_decisions",
    providerModel: "gemini-decision-2",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
    authHeader: "goog_api_key",
    gatewayPrice: GEMINI_DECISION_GATEWAY_PRICE,
  },
  {
    id: "fireworks/decisions:rune",
    provider: "fireworks",
    label: "Fireworks Rune",
    description: "Fireworks' decision model, on your Fireworks key.",
    wire: "openai_decisions",
    providerModel: "accounts/fireworks/models/rune",
    endpoint: "https://api.fireworks.ai/inference/v1/decisions",
  },
];

/**
 * An `https` Azure AI endpoint: the resource name, one of Azure's own AI domains, then only a
 * path. A port, credentials or any other host never match.
 */
const AZURE_AI_ENDPOINT =
  /^https:\/\/([a-z0-9][a-z0-9-]{0,62})\.(?:openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)(?:[/?#].*)?$/i;

/** An endpoint read as Azure: its resource name, or `not_azure` for any other URL. */
export type AzureEndpointRead =
  | Readonly<{ kind: "azure"; resource: string }>
  | Readonly<{ kind: "not_azure" }>;

export function azureResourceOf(endpoint: string): AzureEndpointRead {
  const resource = AZURE_AI_ENDPOINT.exec(endpoint.trim())?.[1];
  return resource ? { kind: "azure", resource: resource.toLowerCase() } : { kind: "not_azure" };
}

export function findDecisionModel(id: string): DecisionModelEntry | undefined {
  const canonical = canonicalModelId(id);
  return DECISION_MODELS.find((entry) => entry.id === canonical);
}

/** A decision model's title in a picker row or chip, beside its provider icon. */
export function decisionModelPickerTitle(entry: DecisionModelEntry): string {
  return entry.pickerLabel ?? entry.label;
}

/** Whether a picker may offer this own-key decision model for a new pick. */
export function isOfferedDecisionModel(entry: DecisionModelEntry): boolean {
  return entry.retired !== true;
}

export function isDecisionModelId(id: string): boolean {
  return findDecisionModel(id) !== undefined;
}

/**
 * Whether LangWatch's Instant Evals judge answers an LLM judge naming this id, never a chat model
 * of the project: a decision model, or LangWatch Judge (preview).
 */
export function isInstantEvalJudgedModelId(id: string): boolean {
  return isDecisionModelId(id) || isLangWatchJudgeModelId(id);
}

/** Whether a stored column value runs on the organization's own key. */
export function isOwnDecisionModelId(id: string): boolean {
  return isDecisionModelId(id) && !isLangWatchDecisionModelId(id);
}

/** The decision model a retired check asks, or none: a chat model judges it. */
export type DefaultJudgeModel =
  | Readonly<{ kind: "decision"; model: string }>
  | Readonly<{ kind: "project_model" }>;

/**
 * What a retired check asks (ADR-286): the decision model the project runs Instant Evals on, else
 * on a self-hosted install the first one its own keys run, else a chat model. On the hosted
 * product only a ready model of the project's own counts, so no text goes to LangWatch Instant.
 */
export function defaultJudgeModelOf({
  isSaas,
  column,
  available,
}: {
  isSaas: boolean;
  /** What the project's Instant Evals run on. */
  column: Readonly<{ kind: "langwatch" }> | Readonly<{ kind: string; model: string }>;
  available: readonly { value: string; onlyIfPicked?: true }[];
}): DefaultJudgeModel {
  const isAsked = !isSaas || column.kind === "own";
  if ("model" in column && isAsked) return { kind: "decision", model: column.model };
  if (isSaas) return { kind: "project_model" };
  const own = available.find(
    ({ value, onlyIfPicked }) => isOwnDecisionModelId(value) && !onlyIfPicked,
  );
  return own ? { kind: "decision", model: own.value } : { kind: "project_model" };
}

/** Whether an id names one of LangWatch's hosted decision models, under any of its ids. */
export function isLangWatchDecisionModelId(id: string): boolean {
  return findDecisionModel(id)?.provider === "langwatch";
}

/** Why a project's own decision model cannot run; none of them falls back to LangWatch. */
export const DECISION_MODEL_UNAVAILABLE_REASONS = [
  // The flag is off for the organization; it never falls back to the billed classifier.
  "not_enabled",
  "provider_missing",
  "provider_disabled",
  "key_missing",
  // A row field the endpoint is built from names a host the catalogue does not allow.
  "endpoint_invalid",
] as const;
export type DecisionModelUnavailableReason = (typeof DECISION_MODEL_UNAVAILABLE_REASONS)[number];

/** What a project's Instant Evals run on (ADR-182 decision 5). */
export type DecisionModelResolution =
  | Readonly<{ kind: "langwatch" }>
  | Readonly<{
      kind: "own";
      model: string;
      wire: DecisionModelWire;
      providerModel: string;
      /** The provider URL with its account or resource filled in. */
      endpoint: string;
      authHeader: DecisionModelAuthHeader;
      /** Decrypted, for the judge's call only; never logged or returned to a browser. */
      apiKey: string;
    }>
  | Readonly<{ kind: "own_unavailable"; model: string; reason: DecisionModelUnavailableReason }>;
