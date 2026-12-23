import type { LLMModelPricing } from "@langwatch/model-provider-contract";

import {
  ratesOf,
  type CatalogUpdate,
  type PriceChange,
  type PriceField,
} from "./catalog-safe-update.rules.ts";

/** Rows a report section lists before it only counts, so the report fits a pull request body. */
const MAX_ROWS_PER_SECTION = 40;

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

  const droppedTiers = rowsByModel(update.droppedTierRates, ({ field, rate }) =>
    priceOf(field, rate),
  );

  return [
    "## Catalog update",
    "",
    `Added ${update.added.length}, removed ${update.removed.length}, left out ${update.leftOut.length}. Models with a price kept: ${kept.length}, held: ${held.length}, moved a lot: ${moved.length}. Token prices are per million tokens.`,
    ...section({
      title: "Billing unit changed: the old price stays until a person acts",
      note: "This turns auto-merge off. If the vendor's price page confirms the new unit, replace the old price with the new one in `model-catalog.json`.",
      rows: update.unitChanges.map(
        ({ modelId, previous, upstream }) =>
          `\`${modelId}\`: old price ${pricesWithUnitOf({ modelId, pricing: previous })}; new price ${pricesWithUnitOf({ modelId, pricing: upstream })}`,
      ),
    }),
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
      title: "Long prompt prices taken away: litellm decides them and no longer has them",
      rows: droppedTiers,
    }),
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

/** Every price of a model with its unit written out, as "input $2.5 per million tokens". */
function pricesWithUnitOf(model: { modelId: string; pricing: LLMModelPricing }): string {
  return ratesOf(model)
    .map((rate) => {
      const unit = isPerToken(rate.field) ? " per million tokens" : "";
      return `${labelOf(rate)} ${priceOf(rate.field, rate.rate)}${unit}`;
    })
    .join(", ");
}

/** `inputCacheReadPerToken` as "input cache read". */
function labelOf({ field, promptTokensAbove }: PriceField): string {
  const label = field
    .replace(/(Cost)?Per[A-Z][a-z]+$/, "")
    .replace(/([A-Z]|\d+h)/g, " $1")
    .toLowerCase();
  return promptTokensAbove === undefined ? label : `${label} above ${promptTokensAbove} tokens`;
}

const isPerToken = (field: string): boolean => field.endsWith("PerToken");

function priceOf(field: string, rate: number): string {
  const dollars = Number((isPerToken(field) ? rate * 1_000_000 : rate).toPrecision(4));
  const unit = /Per([A-Z][a-z]+)$/.exec(field)?.[1]?.toLowerCase();
  return isPerToken(field) ? `$${dollars}` : `$${dollars} per ${unit}`;
}
