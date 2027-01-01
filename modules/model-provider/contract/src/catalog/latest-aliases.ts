/**
 * Virtual "latest" / "latest-mini" aliases: resolve to the provider's pinned
 * main/fast tier model at read time (`MODEL_PINS` in `./model-tiers.ts`).
 * Code-only, and only openai/anthropic/gemini are aliased.
 */
import { llmModels } from "./model-catalog.ts";
import type { LLMModelRegistry } from "./model-catalog.types.ts";
import { isShutDownModel } from "./model-shutdowns.ts";
import {
  compareModelSortKeys,
  type ModelSortKey,
  type ModelVariant,
  deriveChatModelRank,
  MODEL_PINS,
  pickPinnedModel,
} from "./model-tiers.ts";
import { providerModelIdOf } from "./provider-catalogue-vendors.ts";

const REGISTRY = llmModels.models;

export const LATEST_ALIAS_SUFFIXES = ["latest", "latest-mini"] as const;
export type LatestAliasSuffix = (typeof LATEST_ALIAS_SUFFIXES)[number];

export const LATEST_ALIAS_PROVIDERS = ["openai", "anthropic", "gemini"] as const;
export type LatestAliasProvider = (typeof LATEST_ALIAS_PROVIDERS)[number];

const ALIAS_PATTERN = new RegExp(
  `^(${LATEST_ALIAS_PROVIDERS.join("|")})\\/(${LATEST_ALIAS_SUFFIXES.join("|")})$`,
);

export interface LatestAliasParts {
  provider: LatestAliasProvider;
  suffix: LatestAliasSuffix;
}

/** Returns the parsed parts for a `<provider>/<suffix>` alias, or null. */
export function parseLatestAlias(model: string): LatestAliasParts | null {
  const match = ALIAS_PATTERN.exec(model);
  if (!match) return null;
  return {
    provider: match[1] as LatestAliasProvider,
    suffix: match[2] as LatestAliasSuffix,
  };
}

export function isLatestAlias(model: string): boolean {
  return ALIAS_PATTERN.test(model);
}

/** The newest chat model of a provider's tier in `models`, whatever is pinned, or null. */
function pickNewestRankedModel({
  provider,
  variant,
  models,
}: {
  provider: string;
  variant: ModelVariant;
  models: LLMModelRegistry["models"];
}): string | null {
  const candidates: (ModelSortKey & { id: string })[] = [];
  for (const model of Object.values(models)) {
    if (model.provider !== provider || model.mode !== "chat") continue;
    if (isShutDownModel(model.id)) continue;
    const parsed = deriveChatModelRank({ id: model.id, provider, variant });
    if (parsed) candidates.push({ id: model.id, ...parsed });
  }
  candidates.sort(compareModelSortKeys);
  return candidates[0]?.id ?? null;
}

/** A provider's pinned model for a tier, else the newest the catalog ranks, or null. */
export function pickChatModel(provider: string, variant: ModelVariant): string | null {
  const pin = pickPinnedModel({ provider, variant });
  if (pin && REGISTRY[pin]) return pin;
  return pickNewestRankedModel({ provider, variant, models: REGISTRY });
}

/** A pin a person should look at: gone from the catalog, or behind the newest model of its tier. */
export type OutdatedModelPin = { provider: string; variant: ModelVariant; pinned: string } & (
  | { status: "missing" }
  | { status: "behind"; newest: string }
);

/** The pins `models` no longer carries or has a newer model for, for the catalog sync to report. */
export function findOutdatedModelPins({
  models = REGISTRY,
}: { models?: LLMModelRegistry["models"] } = {}): OutdatedModelPin[] {
  return Object.entries(MODEL_PINS).flatMap(([provider, pins]) =>
    (["main", "fast"] as const).flatMap((variant): OutdatedModelPin[] => {
      const pinned = pins[variant];
      // Without the pin to compare with, the newest model left may be an older one.
      if (!models[pinned]) return [{ provider, variant, pinned, status: "missing" }];
      const newest = pickNewestRankedModel({ provider, variant, models });
      return newest && newest !== pinned
        ? [{ provider, variant, pinned, status: "behind", newest }]
        : [];
    }),
  );
}

/**
 * The chat model a provider card recommends: the same main-tier pick
 * `<provider>/latest` resolves to where that alias exists.
 * Provider-qualified, e.g. `openai/gpt-5.6-terra`.
 */
export function pickRecommendedChatModel(provider: string): string | null {
  const pick = pickChatModel(provider, "main");
  return pick === null ? null : providerModelIdOf(pick);
}

/**
 * Resolves an alias to its concrete current pick, e.g. `openai/gpt-5.6-luna`.
 * Empty if the input is not an alias or nothing matches the variant.
 */
export function findAliasTarget(model: string): string[] {
  const parts = parseLatestAlias(model);
  if (!parts) return [];
  const target = pickChatModel(parts.provider, parts.suffix === "latest" ? "main" : "fast");
  return target ? [target] : [];
}

/**
 * If the input is a latest-alias, returns the resolved concrete model id;
 * otherwise returns it unchanged. Use this at every read-time boundary
 * handing a model id to a downstream service that doesn't understand aliases.
 */
export function expandLatestAlias(model: string): string {
  const resolved = findAliasTarget(model)[0];
  return resolved ?? model;
}

export interface LatestAliasEntry {
  /** The alias id stored in config and shown as the value, e.g. `openai/latest`. */
  alias: string;
  /** The concrete model id the alias currently resolves to, e.g. `openai/gpt-5.6-terra`. */
  resolved: string | null;
  provider: LatestAliasProvider;
  suffix: LatestAliasSuffix;
}

/**
 * Enumerates every supported alias paired with its current resolution.
 * Used by the model picker to render the two virtual entries per provider
 * with a subtitle showing the concrete model.
 */
export function allLatestAliases(): LatestAliasEntry[] {
  const out: LatestAliasEntry[] = [];
  for (const provider of LATEST_ALIAS_PROVIDERS) {
    for (const suffix of LATEST_ALIAS_SUFFIXES) {
      const alias = `${provider}/${suffix}`;
      out.push({
        alias,
        resolved: findAliasTarget(alias)[0] ?? null,
        provider,
        suffix,
      });
    }
  }
  return out;
}

/**
 * The platform fallback model: what `openai/latest` resolves to, so a surface
 * falling back to it shows the model the Default Models settings call "Latest".
 */
export const DEFAULT_MODEL = findAliasTarget("openai/latest")[0] ?? "openai/gpt-6-luna";
