import {
  findMatchingModelCost,
  findOutdatedModelPins,
  catalogCostRatesOf,
  type LLMModelEntry,
  type LLMModelPricing,
  type OutdatedModelPin,
} from "@langwatch/model-provider-contract";

import {
  findUnpricedModels,
  hasUsableRate,
  pricedUnits,
  type UnitChange,
} from "./catalog-price-audit.rules.ts";

/** One vendor sets these prices, so a big move is as likely a source error as a real change. */
const HELD_PROVIDERS: ReadonlySet<string> = new Set(["openai", "anthropic", "gemini"]);

/** Open weight models many hosts serve at their own price, so big moves are normal. */
const OPEN_WEIGHT_MODELS: readonly RegExp[] = [/^openai\/gpt-oss/, /^gemini\/gemma/];

/** A price moves big when it more than doubles or more than halves. */
const BIG_MOVE_FACTOR = 2;

type PricingTier = NonNullable<LLMModelPricing["tiers"]>[number];

/** One price field of one model. */
export type PriceField = {
  modelId: string;
  field: string;
  /** Set for a rate that only applies to prompts above this many tokens. */
  promptTokensAbove?: number;
};

/** One rate of one model that this run added or took away. */
export type ModelRate = PriceField & { rate: number };

/** One price field of one model, before and after this run. */
export type PriceChange = PriceField & {
  previous: number;
  /** What the source says now; undefined when it no longer sends the field. */
  upstream: number | undefined;
  /** Set on a kept cache read price that is odd: the input price it now sits above. */
  aboveInputPrice?: number;
};

/** What a sync run did to the catalog, for the pull request it opens. */
export type CatalogUpdate = {
  added: string[];
  removed: { modelId: string; isInOverlay: boolean }[];
  /** New models without a usable price, and the model whose price their calls get, if any. */
  leftOut: { modelId: string; pricedAs: string | undefined }[];
  /** Models the catalog had without a price, a router among them, that got one. */
  nowPriced: string[];
  /** Rates that models with a price gained; taken as they come. */
  newRates: ModelRate[];
  /** Models whose source moved to another billing unit: the old pricing stays, a person decides. */
  unitChanges: UnitChange[];
  /** Long prompt rates taken away because litellm, which decides them, no longer has the tier. */
  droppedTierRates: ModelRate[];
  /** Fields the source dropped or zeroed: the old price stays. */
  kept: PriceChange[];
  /** Big moves not taken: the old price stays. */
  held: PriceChange[];
  /** Big moves taken. */
  moved: PriceChange[];
  /** Pinned `latest` models that are gone or behind a newer one; only a person moves a pin. */
  outdatedPins: OutdatedModelPin[];
};

type PriceChanges = Pick<CatalogUpdate, "kept" | "held" | "moved">;

type SettledPricing = PriceChanges &
  Pick<CatalogUpdate, "unitChanges" | "droppedTierRates"> & { pricing: LLMModelPricing };

/**
 * The catalog to write: the generated one, minus new models without a price, in the order the
 * previous catalog has. No model that stays loses a price or takes a suspicious move.
 */
export function settleCatalog({
  previous,
  generated,
  overlay,
  tiersFromLitellm = new Set(),
}: {
  previous: Record<string, LLMModelEntry>;
  generated: Record<string, LLMModelEntry>;
  overlay: Record<string, LLMModelEntry>;
  /** Models whose long prompt tiers litellm decided in this run: a tier it lacks is gone. */
  tiersFromLitellm?: ReadonlySet<string>;
}): { models: Record<string, LLMModelEntry>; update: CatalogUpdate } {
  const isNew = (id: string) => !Object.hasOwn(previous, id);
  const hasPrice = (entry: LLMModelEntry | undefined) => hasUsableRate(entry?.pricing);
  const unpriced = new Set(
    findUnpricedModels(generated).filter((id) => isNew(id) && !hasPrice(generated[id])),
  );
  const added = Object.keys(generated)
    .filter((id) => isNew(id) && !unpriced.has(id))
    .toSorted();

  const models: Record<string, LLMModelEntry> = {};
  const changes: PriceChanges = { kept: [], held: [], moved: [] };
  const newRates: ModelRate[] = [];
  const unitChanges: UnitChange[] = [];
  const droppedTierRates: ModelRate[] = [];
  for (const [modelId, before] of Object.entries(previous)) {
    const after = generated[modelId];
    if (!after) continue;
    const settled = settlePricing({
      entry: after,
      previous: before.pricing,
      isTierSetFinal: tiersFromLitellm.has(modelId),
    });
    models[modelId] = inOrderOf(before, { ...after, pricing: settled.pricing });
    changes.kept.push(...settled.kept);
    changes.held.push(...settled.held);
    changes.moved.push(...settled.moved);
    unitChanges.push(...settled.unitChanges);
    droppedTierRates.push(...settled.droppedTierRates);
    newRates.push(...newRatesOf({ modelId, previous: before.pricing, pricing: settled.pricing }));
  }
  for (const id of added) models[id] = generated[id]!;

  const merged = { ...models, ...overlay };
  const rates = catalogCostRatesOf(merged);
  return {
    models,
    update: {
      added,
      removed: Object.keys(previous)
        .filter((id) => !Object.hasOwn(generated, id))
        .map((modelId) => ({ modelId, isInOverlay: Object.hasOwn(overlay, modelId) })),
      leftOut: [...unpriced].map((modelId) => ({
        modelId,
        pricedAs: findMatchingModelCost(modelId, rates)[0]?.model,
      })),
      nowPriced: Object.keys(previous).filter(
        (id) => !hasPrice(previous[id]) && hasPrice(models[id]),
      ),
      newRates,
      unitChanges,
      droppedTierRates,
      ...changes,
      outdatedPins: findOutdatedModelPins({ models: merged }),
    },
  };
}

/** The old timestamp when no model changed, so the same input twice writes the same file. */
export function settleUpdatedAt({
  previous,
  models,
  now,
}: {
  previous: { updatedAt?: string; models: Record<string, LLMModelEntry> };
  models: Record<string, LLMModelEntry>;
  now: string;
}): string {
  const isUnchanged = JSON.stringify(previous.models) === JSON.stringify(models);
  return isUnchanged && previous.updatedAt ? previous.updatedAt : now;
}

function holdsBigMoves({ id, provider }: LLMModelEntry): boolean {
  return HELD_PROVIDERS.has(provider) && !OPEN_WEIGHT_MODELS.some((pattern) => pattern.test(id));
}

function settlePricing({
  entry,
  previous,
  isTierSetFinal,
}: {
  entry: LLMModelEntry;
  previous: LLMModelPricing;
  /** The tiers in `entry` are the whole set, so one that is missing was removed on purpose. */
  isTierSetFinal: boolean;
}): SettledPricing {
  const changes: PriceChanges = { kept: [], held: [], moved: [] };
  const settle = <Rates extends object>(before: Rates, after: Partial<Rates>, above?: number) =>
    settleRates({ entry, before, after, promptTokensAbove: above, changes });

  const { tiers: tiersBefore = [], ...ratesBefore } = previous;
  const { tiers: tiersAfter = [], ...ratesAfter } = entry.pricing;
  const isIn = (tiers: PricingTier[], { promptTokensAbove }: PricingTier) =>
    tiers.some((candidate) => candidate.promptTokensAbove === promptTokensAbove);
  const dropped = isTierSetFinal ? tiersBefore.filter((tier) => !isIn(tiersAfter, tier)) : [];
  const tiers: PricingTier[] = tiersBefore
    .filter((tier) => !dropped.includes(tier))
    .map((tier) => {
      const above = tier.promptTokensAbove;
      const after = tiersAfter.find((candidate) => candidate.promptTokensAbove === above);
      return settle(tier, after ?? { promptTokensAbove: above }, above);
    })
    .concat(tiersAfter.filter((tier) => !isIn(tiersBefore, tier)))
    .toSorted((left, right) => left.promptTokensAbove - right.promptTokensAbove);
  const pricing: LLMModelPricing = {
    ...settle(ratesBefore, ratesAfter),
    ...(tiers.length > 0 ? { tiers } : {}),
  };

  // The source moved to another billing unit. The old and new rate side by side would charge a
  // call twice, so the old pricing stays whole.
  if (pricedUnits(pricing).length > 1 && pricedUnits(entry.pricing).length === 1) {
    return {
      pricing: previous,
      kept: [],
      held: [],
      moved: [],
      droppedTierRates: [],
      unitChanges: [{ modelId: entry.id, previous, upstream: entry.pricing }],
    };
  }
  return {
    pricing,
    ...changes,
    kept: changes.kept.map((change) => markOdd(change, pricing)),
    unitChanges: [],
    droppedTierRates: dropped.flatMap((tier) => tierRatesOf({ modelId: entry.id, tier })),
  };
}

/** Every rate above zero in a pricing, long prompt tiers last. */
export function ratesOf({
  modelId,
  pricing,
}: {
  modelId: string;
  pricing: LLMModelPricing;
}): ModelRate[] {
  const { tiers = [], ...rates } = pricing;
  return [
    ...positiveRatesOf(rates).map(([field, rate]) => ({ modelId, field, rate })),
    ...tiers.flatMap((tier) => tierRatesOf({ modelId, tier })),
  ];
}

function tierRatesOf({ modelId, tier }: { modelId: string; tier: PricingTier }): ModelRate[] {
  const { promptTokensAbove, ...rates } = tier;
  return positiveRatesOf(rates).map(([field, rate]) => ({
    modelId,
    field,
    promptTokensAbove,
    rate,
  }));
}

function positiveRatesOf(rates: object): [field: string, rate: number][] {
  return Object.entries(rates).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0,
  );
}

/** The rates in the settled pricing that a model with a price had no rate for, tiers included. */
function newRatesOf({
  modelId,
  previous,
  pricing,
}: {
  modelId: string;
  previous: LLMModelPricing;
  pricing: LLMModelPricing;
}): ModelRate[] {
  if (!hasUsableRate(previous)) return [];
  return ratesOf({ modelId, pricing }).filter(({ field, promptTokensAbove }) => {
    const before: Record<string, unknown> =
      promptTokensAbove === undefined
        ? { ...previous }
        : { ...previous.tiers?.find((tier) => tier.promptTokensAbove === promptTokensAbove) };
    return !before[field];
  });
}

/** A cache read costs less than fresh input, so a kept one above the input price looks stale. */
function markOdd(change: PriceChange, pricing: LLMModelPricing): PriceChange {
  if (change.field !== "inputCacheReadPerToken") return change;
  const tier = pricing.tiers?.find((t) => t.promptTokensAbove === change.promptTokensAbove);
  const input = tier?.inputCostPerToken ?? pricing.inputCostPerToken;
  return input > 0 && change.previous > input ? { ...change, aboveInputPrice: input } : change;
}

/** The rates to write, recording into `changes` each one that was kept, held or moved big. */
function settleRates<Rates extends object>({
  entry,
  before,
  after,
  promptTokensAbove,
  changes,
}: {
  entry: LLMModelEntry;
  before: Rates;
  after: Partial<Rates>;
  promptTokensAbove: number | undefined;
  changes: PriceChanges;
}): Rates {
  const settled: Record<string, unknown> = { ...after };
  const upstreamRates: Record<string, unknown> = { ...after };
  for (const [field, previous] of Object.entries(before)) {
    if (field === "promptTokensAbove" || typeof previous !== "number" || previous === 0) continue;
    const rate = upstreamRates[field];
    const upstream = typeof rate === "number" ? rate : undefined;
    const change: PriceChange = {
      modelId: entry.id,
      field,
      ...(promptTokensAbove === undefined ? {} : { promptTokensAbove }),
      previous,
      upstream,
    };
    if (isLost({ previous, upstream })) {
      changes.kept.push(change);
      settled[field] = previous;
    } else if (isBigMove({ previous, upstream }) && holdsBigMoves(entry)) {
      changes.held.push(change);
      settled[field] = previous;
    } else if (isBigMove({ previous, upstream })) {
      changes.moved.push(change);
    }
  }
  return inOrderOf(before, settled as Rates);
}

type RateMove = { previous: number; upstream: number | undefined };

/** A negative rate marks a router: it may become a price, but never replaces one. */
function isLost({ previous, upstream }: RateMove): boolean {
  return !upstream || (previous > 0 && upstream < 0);
}

function isBigMove({ previous, upstream }: RateMove): boolean {
  if (!upstream || previous < 0) return false;
  return upstream > previous * BIG_MOVE_FACTOR || upstream < previous / BIG_MOVE_FACTOR;
}

/** `value` with its keys, at every depth, in the order `reference` has them; new keys go last. */
function inOrderOf<Value>(reference: unknown, value: Value): Value {
  if (!isRecord(reference) || !isRecord(value)) return value;
  const keys = [
    ...Object.keys(reference).filter((key) => Object.hasOwn(value, key)),
    ...Object.keys(value).filter((key) => !Object.hasOwn(reference, key)),
  ];
  return Object.fromEntries(
    keys.map((key) => [key, inOrderOf(reference[key], value[key])]),
  ) as Value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
