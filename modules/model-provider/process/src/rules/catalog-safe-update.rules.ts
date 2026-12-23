import {
  findMatchingModelCost,
  findOutdatedModelPins,
  catalogCostRatesOf,
  type LLMModelEntry,
  type LLMModelPricing,
  type OutdatedModelPin,
} from "@langwatch/model-provider-contract";

import { findUnpricedModels, pricedUnits } from "./catalog-price-audit.rules.ts";

/** One vendor sets these prices, so a big move is as likely a source error as a real change. */
const HELD_PROVIDERS: ReadonlySet<string> = new Set(["openai", "anthropic", "gemini"]);

/** Open weight models many hosts serve at their own price, so big moves are normal. */
const OPEN_WEIGHT_MODELS: readonly RegExp[] = [/^openai\/gpt-oss/, /^gemini\/gemma/];

/** A price moves big when it more than doubles or more than halves. */
const BIG_MOVE_FACTOR = 2;

/** Rows a report section lists before it only counts, so the report fits a pull request body. */
const MAX_ROWS_PER_SECTION = 40;

type PricingTier = NonNullable<LLMModelPricing["tiers"]>[number];

/** One price field of one model. */
type PriceField = {
  modelId: string;
  field: string;
  /** Set for a rate that only applies to prompts above this many tokens. */
  promptTokensAbove?: number;
};

/** A rate a model that already had a price did not have before this run. */
export type NewRate = PriceField & { rate: number };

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
  newRates: NewRate[];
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

/**
 * The catalog to write: the generated one, minus new models without a price, in the order the
 * previous catalog has. No model that stays loses a price or takes a suspicious move.
 */
export function settleCatalog({
  previous,
  generated,
  overlay,
}: {
  previous: Record<string, LLMModelEntry>;
  generated: Record<string, LLMModelEntry>;
  overlay: Record<string, LLMModelEntry>;
}): { models: Record<string, LLMModelEntry>; update: CatalogUpdate } {
  const isNew = (id: string) => !Object.hasOwn(previous, id);
  const unpriced = new Set(findUnpricedModels(generated).filter(isNew));
  const added = Object.keys(generated)
    .filter((id) => isNew(id) && !unpriced.has(id))
    .toSorted();

  const models: Record<string, LLMModelEntry> = {};
  const changes: PriceChanges = { kept: [], held: [], moved: [] };
  const newRates: NewRate[] = [];
  for (const [modelId, before] of Object.entries(previous)) {
    const after = generated[modelId];
    if (!after) continue;
    const settled = settlePricing({ entry: after, previous: before.pricing });
    models[modelId] = inOrderOf(before, { ...after, pricing: settled.pricing });
    changes.kept.push(...settled.kept);
    changes.held.push(...settled.held);
    changes.moved.push(...settled.moved);
    newRates.push(...newRatesOf({ modelId, previous: before.pricing, pricing: settled.pricing }));
  }
  for (const id of added) models[id] = generated[id]!;
  const hasPrice = (entry: LLMModelEntry | undefined) => pricedUnits(entry?.pricing).length > 0;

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
}: {
  entry: LLMModelEntry;
  previous: LLMModelPricing;
}): PriceChanges & { pricing: LLMModelPricing } {
  const changes: PriceChanges = { kept: [], held: [], moved: [] };
  const settle = <Rates extends object>(before: Rates, after: Partial<Rates>, above?: number) =>
    settleRates({ entry, before, after, promptTokensAbove: above, changes });

  const { tiers: tiersBefore = [], ...ratesBefore } = previous;
  const { tiers: tiersAfter = [], ...ratesAfter } = entry.pricing;
  const tiers: PricingTier[] = tiersBefore.map((tier) => {
    const above = tier.promptTokensAbove;
    const after = tiersAfter.find((candidate) => candidate.promptTokensAbove === above);
    return settle(tier, after ?? { promptTokensAbove: above }, above);
  });
  tiers.push(
    ...tiersAfter.filter(
      (tier) => !tiersBefore.some((before) => before.promptTokensAbove === tier.promptTokensAbove),
    ),
  );
  const pricing: LLMModelPricing = {
    ...settle(ratesBefore, ratesAfter),
    ...(tiers.length > 0 ? { tiers } : {}),
  };

  // The source moved to another billing unit. The old and new rate side by side would charge a
  // call twice, so the old pricing stays whole.
  if (pricedUnits(pricing).length > 1 && pricedUnits(entry.pricing).length === 1) {
    return {
      pricing: previous,
      kept: changes.kept,
      held: [...changes.held, ...changes.moved],
      moved: [],
    };
  }
  return { pricing, ...changes, kept: changes.kept.map((change) => markOdd(change, pricing)) };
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
}): NewRate[] {
  if (pricedUnits(previous).length === 0) return [];
  const gained = (before: object, after: object, above?: number): NewRate[] => {
    const known: Record<string, unknown> = { ...before };
    return Object.entries(after).flatMap(([field, rate]) =>
      field === "promptTokensAbove" || known[field] || typeof rate !== "number" || rate <= 0
        ? []
        : [{ modelId, field, ...(above === undefined ? {} : { promptTokensAbove: above }), rate }],
    );
  };

  const { tiers = [], ...rates } = pricing;
  return [
    ...gained(previous, rates),
    ...tiers.flatMap((tier) => {
      const above = tier.promptTokensAbove;
      const before = previous.tiers?.find((candidate) => candidate.promptTokensAbove === above);
      return gained(before ?? {}, tier, above);
    }),
  ];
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

/** Markdown for the weekly sync pull request body: counts first, then one section per kind. */
export function renderCatalogUpdateMarkdown(update: CatalogUpdate): string {
  const kept = rowsByModel(update.kept, ({ field, previous }) => priceOf(field, previous));
  const held = rowsByModel(update.held, moveOf);
  const newRates = rowsByModel(update.newRates, ({ field, rate }) => priceOf(field, rate));
  const moved = rowsByModel(update.moved, moveOf);
  const odd = rowsByModel(
    update.kept.filter((change) => change.aboveInputPrice !== undefined),
    ({ field, previous, aboveInputPrice = 0 }) =>
      `${priceOf(field, previous)} is above input ${priceOf(field, aboveInputPrice)}`,
  );

  return [
    "## Catalog update",
    "",
    `Added ${update.added.length}, removed ${update.removed.length}, left out ${update.leftOut.length}. Models with a price kept: ${kept.length}, held: ${held.length}, moved a lot: ${moved.length}. Token prices are per million tokens.`,
    ...section({
      title: "Left out: new, but no usable price",
      rows: update.leftOut.map(({ modelId, pricedAs }) =>
        pricedAs
          ? `\`${modelId}\`: until it has a price, its calls are priced as \`${pricedAs}\``
          : `\`${modelId}\`: until it has a price, its calls have no cost`,
      ),
    }),
    ...section({
      title: "Now has a price",
      note: "If one of these is on a list of known unpriced models, its line there can go.",
      rows: update.nowPriced.map((modelId) => `\`${modelId}\``),
    }),
    ...section({ title: "New rates on models that already had a price", rows: newRates }),
    ...section({ title: "Kept: the source stopped sending this price", rows: kept }),
    ...section({
      title: "Odd: a kept cache read price above the input price",
      note: "The old price stays. Check the vendor's price page and correct it in `model-catalog.json`.",
      rows: odd,
    }),
    ...section({
      title: "Held at the old price: more than doubled or halved",
      note: "If the vendor's price page confirms a move, set the new price in `model-catalog.json`.",
      rows: held,
    }),
    ...section({
      title: "Outdated pins: a person must move these",
      note: "The sync never moves a pin. Some wait on purpose: read the comment on `MODEL_PINS` in `model-tiers.ts` before you change one there.",
      rows: update.outdatedPins.map((pin) => {
        const state =
          pin.status === "behind" ? `\`${pin.newest}\` is newer` : "missing from the catalog";
        return `\`${pin.pinned}\` (${pin.provider} ${pin.variant}): ${state}`;
      }),
    }),
    ...section({ title: "Big moves that went through", rows: moved }),
    ...section({
      title: "Removed",
      rows: update.removed.map(({ modelId, isInOverlay }) =>
        isInOverlay ? `\`${modelId}\`: the overlay still prices it` : `\`${modelId}\``,
      ),
    }),
  ].join("\n");
}

function section({ title, note, rows }: { title: string; note?: string; rows: string[] }) {
  if (rows.length === 0) return [];
  const hidden = rows.length - MAX_ROWS_PER_SECTION;
  return [
    "",
    `### ${title} (${rows.length})`,
    "",
    ...(note ? [note, ""] : []),
    ...rows.slice(0, MAX_ROWS_PER_SECTION).map((row) => `- ${row}`),
    ...(hidden > 0 ? [`- and ${hidden} more, listed in the job log`] : []),
  ];
}

/** One row per model, its price fields side by side. */
function rowsByModel<Change extends PriceField>(
  changes: Change[],
  describe: (change: Change) => string,
): string[] {
  const modelIds = [...new Set(changes.map((change) => change.modelId))];
  return modelIds.map((modelId) => {
    const prices = changes
      .filter((change) => change.modelId === modelId)
      .map((change) => `${labelOf(change)} ${describe(change)}`);
    return `\`${modelId}\`: ${prices.join(", ")}`;
  });
}

const moveOf = ({ field, previous, upstream = 0 }: PriceChange): string =>
  `${priceOf(field, previous)} → ${priceOf(field, upstream)}`;

/** `inputCacheReadPerToken` as "input cache read". */
function labelOf({ field, promptTokensAbove }: PriceField): string {
  const label = field
    .replace(/(Cost)?Per[A-Z][a-z]+$/, "")
    .replace(/([A-Z]|\d+h)/g, " $1")
    .toLowerCase();
  return promptTokensAbove === undefined ? label : `${label} above ${promptTokensAbove} tokens`;
}

function priceOf(field: string, rate: number): string {
  const unit = /Per([A-Z][a-z]+)$/.exec(field)?.[1]?.toLowerCase();
  const isPerToken = unit === "token";
  const dollars = Number((isPerToken ? rate * 1_000_000 : rate).toPrecision(4));
  return isPerToken ? `$${dollars}` : `$${dollars} per ${unit}`;
}
