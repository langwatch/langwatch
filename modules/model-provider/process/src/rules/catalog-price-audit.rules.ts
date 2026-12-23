import type { LLMModelEntry, LLMModelPricing } from "@langwatch/model-provider-contract";

/**
 * Catalog audit: catches missing prices, wrong billing units, stale overlay
 * entries and cross-source disagreements — all bill silently at the wrong
 * amount. Reports only; a baseline holds accepted findings.
 */

/** Rate fields that can actually price a request, grouped by billing unit. */
const FIELD_UNITS = {
  inputCostPerToken: "token",
  outputCostPerToken: "token",
  audioCostPerToken: "token",
  audioOutputCostPerToken: "token",
  imageCostPerToken: "token",
  imageOutputCostPerToken: "token",
  inputCacheReadPerToken: "token",
  inputCacheWritePerToken: "token",
  inputCacheWrite1hPerToken: "token",
  inputCostPerCharacter: "character",
  inputCostPerSecond: "second",
} as const satisfies Partial<Record<keyof LLMModelPricing, string>>;

const PRICEABLE_FIELDS = Object.keys(FIELD_UNITS) as (keyof typeof FIELD_UNITS)[];

/**
 * Models the catalog prices at zero on purpose: Codex bills the user's
 * ChatGPT plan, and every `openrouter/` id is a router rather than a model.
 */
const PRICED_ELSEWHERE = [/^openai_codex\//, /^openrouter\//];

export function isPricedElsewhere(modelId: string): boolean {
  return PRICED_ELSEWHERE.some((pattern) => pattern.test(modelId));
}

/** The distinct billing units a pricing entry actually charges for. */
export function pricedUnits(pricing: LLMModelPricing | undefined): string[] {
  const units: string[] = [];
  if (!pricing) return units;
  for (const field of PRICEABLE_FIELDS) {
    const unit = FIELD_UNITS[field];
    if ((pricing[field] ?? 0) > 0 && !units.includes(unit)) units.push(unit);
  }
  return units;
}

/**
 * Whether any call to the model can cost something, a rate per web search or for long prompts
 * among them. The audit is stricter: it still lists a model whose ordinary tokens cost nothing.
 */
export function hasUsableRate(pricing: LLMModelPricing | undefined): boolean {
  const hasTierRate = (pricing?.tiers ?? []).some(({ promptTokensAbove: _above, ...rates }) =>
    Object.values(rates).some((rate) => (rate ?? 0) > 0),
  );
  return hasAnyRate(pricing) || (pricing?.webSearchCostPerQuery ?? 0) > 0 || hasTierRate;
}

function hasAnyRate(pricing: LLMModelPricing | undefined): boolean {
  return pricedUnits(pricing).length > 0;
}

/**
 * OpenRouter prices a router at -1, meaning the rate of whichever model it routes to. Some
 * routers sit under a vendor prefix (`nvidia/switchyard`), so the marker counts, not the id.
 */
function isRouterPricing(pricing: LLMModelPricing | undefined): boolean {
  return (pricing?.inputCostPerToken ?? 0) < 0 && (pricing?.outputCostPerToken ?? 0) < 0;
}

/** Catalog entries that would price an ordinary request at zero. */
export function findUnpricedModels(models: Record<string, LLMModelEntry>): string[] {
  return Object.keys(models)
    .filter((id) => {
      const pricing = models[id]?.pricing;
      return !isPricedElsewhere(id) && !isRouterPricing(pricing) && !hasAnyRate(pricing);
    })
    .toSorted();
}

/**
 * Entries that price more than one unit. A span can report tokens and a duration at once, so
 * such an entry charges the same request twice. Sorted by id.
 */
export function findMultiUnitModels(
  models: Record<string, LLMModelEntry>,
): { modelId: string; units: string[] }[] {
  return Object.entries(models)
    .map(([modelId, entry]) => ({ modelId, units: pricedUnits(entry.pricing).toSorted() }))
    .filter(({ units }) => units.length > 1)
    .toSorted((a, b) => a.modelId.localeCompare(b.modelId));
}

type UnitMismatch = {
  modelId: string;
  origin: "overlay" | "generated";
  catalogUnits: string[];
  upstreamUnits: string[];
  source: string;
};

/** A model whose source now bills another unit. The catalog keeps `previous`, not `upstream`. */
export type UnitChange = {
  modelId: string;
  previous: LLMModelPricing;
  upstream: LLMModelPricing;
};

type PriceDisagreement = {
  modelId: string;
  origin: "overlay" | "generated";
  field: string;
  catalog: number;
  upstream: number;
  /** Relative gap, 0 to 1. */
  gap: number;
  source: string;
};

export type AuditReport = {
  unpriced: string[];
  unitMismatch: UnitMismatch[];
  /** Always blocking, also when no second source has a rate to compare with. */
  unitChanges: UnitChange[];
  /** Entries priced in two or more units. Always blocking: no baseline accepts them. */
  multiUnit: { modelId: string; units: string[] }[];
  /** Hand-written overlay rates that disagree with upstream. */
  drift: PriceDisagreement[];
  /** Generated rates that disagree between the two upstream sources. */
  crossSource: PriceDisagreement[];
  /** Overlay entries that override a base-catalog entry of the same id. */
  overriding: string[];
  /** Models upstream prices that the catalog cannot express yet. */
  unrepresentable: { id: string; fields: string[] }[];
};

/** Below this the two sources are quoting the same price with different rounding. */
const MATERIAL_GAP = 0.05;

function relativeGap(a: number, b: number): number {
  if (a === b) return 0;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return scale === 0 ? 0 : Math.abs(a - b) / scale;
}

/**
 * Compares a catalog entry against one upstream source. Only fields BOTH
 * sides price are compared for value — a field one side carries alone is a
 * coverage difference, not a wrong number.
 */
function compareEntry({
  modelId,
  origin,
  catalog,
  upstream,
  source,
}: {
  modelId: string;
  origin: "overlay" | "generated";
  catalog: LLMModelPricing;
  upstream: LLMModelPricing;
  source: string;
}): { mismatch: UnitMismatch | null; disagreements: PriceDisagreement[] } {
  const catalogUnits = pricedUnits(catalog);
  const upstreamUnits = pricedUnits(upstream);

  let mismatch: UnitMismatch | null = null;
  if (catalogUnits.length > 0 && upstreamUnits.length > 0) {
    const shared = catalogUnits.some((unit) => upstreamUnits.includes(unit));
    if (!shared) {
      mismatch = {
        modelId,
        origin,
        catalogUnits: [...catalogUnits].toSorted(),
        upstreamUnits: [...upstreamUnits].toSorted(),
        source,
      };
    }
  }

  const disagreements: PriceDisagreement[] = [];
  for (const field of PRICEABLE_FIELDS) {
    const ours = catalog[field];
    const theirs = upstream[field];
    if (!ours || !theirs) continue;
    const gap = relativeGap(ours, theirs);
    if (gap > MATERIAL_GAP) {
      disagreements.push({ modelId, origin, field, catalog: ours, upstream: theirs, gap, source });
    }
  }

  return { mismatch, disagreements };
}

function checkModels({
  models,
  origin,
  upstream,
  unitMismatch,
  into,
}: {
  models: Record<string, LLMModelEntry>;
  origin: "overlay" | "generated";
  upstream: Record<string, Record<string, LLMModelPricing>>;
  unitMismatch: UnitMismatch[];
  into: PriceDisagreement[];
}): void {
  for (const [modelId, entry] of Object.entries(models)) {
    if (isPricedElsewhere(modelId)) continue;
    if (!entry.pricing) continue;
    for (const [source, byId] of Object.entries(upstream)) {
      const upstreamPricing = byId[modelId];
      if (!upstreamPricing) continue;
      const result = compareEntry({
        modelId,
        origin,
        catalog: entry.pricing,
        upstream: upstreamPricing,
        source,
      });
      if (result.mismatch) unitMismatch.push(result.mismatch);
      into.push(...result.disagreements);
    }
  }
}

export function auditCatalog({
  overlay,
  generated,
  upstream,
  unrepresentable = [],
  unitChanges = [],
}: {
  overlay: Record<string, LLMModelEntry>;
  generated: Record<string, LLMModelEntry>;
  /** Catalog-shaped upstream pricing by model id, per source name. */
  upstream: Record<string, Record<string, LLMModelPricing>>;
  unrepresentable?: { id: string; fields: string[] }[];
  /** Unit changes the settled `generated` catalog did not take. */
  unitChanges?: UnitChange[];
}): AuditReport {
  const unitMismatch: UnitMismatch[] = [];
  const drift: PriceDisagreement[] = [];
  const crossSource: PriceDisagreement[] = [];
  const overriding: string[] = [];

  // A generated entry the overlay overrides never bills: the overlay wins at
  // load time, and the drift check already holds the overlay's rate against
  // upstream. Reporting the generated rate as well would show a wrong number
  // that is already corrected.
  const notOverridden = Object.fromEntries(
    Object.entries(generated).filter(([modelId]) => !overlay[modelId]),
  );

  checkModels({ models: overlay, origin: "overlay", upstream, unitMismatch, into: drift });
  checkModels({
    models: notOverridden,
    origin: "generated",
    upstream,
    unitMismatch,
    into: crossSource,
  });

  for (const modelId of Object.keys(overlay)) {
    if (generated[modelId]) overriding.push(modelId);
  }

  const byGap = (a: PriceDisagreement, b: PriceDisagreement) => b.gap - a.gap;
  drift.sort(byGap);
  crossSource.sort(byGap);
  unitMismatch.sort((a, b) => a.modelId.localeCompare(b.modelId));

  return {
    unpriced: findUnpricedModels({ ...overlay, ...generated }),
    unitMismatch,
    unitChanges,
    multiUnit: findMultiUnitModels({ ...generated, ...overlay }),
    drift,
    crossSource,
    overriding: overriding.toSorted(),
    unrepresentable,
  };
}

export type AuditBaseline = {
  /** Model ids known to carry no price, left out of the report, each with the reason. */
  unpriced?: Record<string, string>;
  /** `modelId::field` keys allowed to disagree, each with the reason. */
  disagreements?: Record<string, string>;
  /** Model ids allowed to price a different unit than upstream. */
  unitMismatch?: Record<string, string>;
};

/**
 * The report without the price rows the baseline already accepts. Once a person has looked at
 * a row, repeating it every week buries the unchecked ones. The reason stays in the baseline.
 */
export function withoutAcceptedFindings(report: AuditReport, baseline: AuditBaseline): AuditReport {
  const isUnchecked = (d: PriceDisagreement) =>
    !baseline.disagreements?.[`${d.modelId}::${d.field}`];
  return {
    ...report,
    unpriced: report.unpriced.filter((id) => !baseline.unpriced?.[id]),
    drift: report.drift.filter(isUnchecked),
    crossSource: report.crossSource.filter(isUnchecked),
  };
}

/**
 * Findings that stop the weekly update: a price in the wrong or a changed unit, or in two units,
 * is off by a large factor on every call. Missing prices, overlay drift and cross-source
 * disagreements are reported only, so they never keep the other price updates from landing.
 */
export function blockingFindings(report: AuditReport, baseline: AuditBaseline): string[] {
  const blocking = report.unitChanges.map(
    ({ modelId, previous, upstream }) =>
      `unit change: ${modelId} keeps its price per ${pricedUnits(previous).join("+")}, the source now bills per ${pricedUnits(upstream).join("+")}`,
  );

  for (const m of report.unitMismatch) {
    if (!baseline.unitMismatch?.[m.modelId]) {
      blocking.push(
        `wrong unit: ${m.modelId} prices ${m.catalogUnits.join("+")}, ${m.source} bills ${m.upstreamUnits.join("+")}`,
      );
    }
  }
  for (const m of report.multiUnit) {
    blocking.push(
      `two units: ${m.modelId} prices ${m.units.join("+")}, a request would be charged twice`,
    );
  }

  return blocking;
}

const pct = (gap: number) => `${(gap * 100).toFixed(0)}%`;

function priceTable(rows: PriceDisagreement[]): string[] {
  return [
    "| Model | Field | Catalog | Upstream | Gap | Source |",
    "|-------|-------|---------|----------|-----|--------|",
    ...rows.map(
      (d) =>
        `| \`${d.modelId}\` | ${d.field} | ${d.catalog} | ${d.upstream} | ${pct(d.gap)} | ${d.source} |`,
    ),
  ];
}

/** Markdown for the weekly sync pull request body and the job log. */
export function renderAuditMarkdown(report: AuditReport, blocking: string[]): string {
  const out: string[] = ["## Price registry audit"];

  const nothing =
    report.unpriced.length === 0 &&
    report.unitMismatch.length === 0 &&
    report.unitChanges.length === 0 &&
    report.multiUnit.length === 0 &&
    report.drift.length === 0 &&
    report.crossSource.length === 0 &&
    report.unrepresentable.length === 0;
  if (nothing) {
    out.push("", "No new findings.");
    return out.join("\n");
  }

  if (blocking.length > 0) {
    out.push(
      "",
      `**${blocking.length} new finding(s) need a decision before this merges.**`,
      "",
      ...blocking.map((line) => `- ${line}`),
    );
  }

  if (report.unpriced.length > 0) {
    out.push(
      "",
      `### No price (${report.unpriced.length})`,
      "",
      "These bill ordinary tokens at zero dollars and the spend row still settles.",
      "",
      ...report.unpriced.map((id) => `- \`${id}\``),
    );
  }

  if (report.unitMismatch.length > 0) {
    out.push(
      "",
      `### Priced in a unit the vendor does not bill (${report.unitMismatch.length})`,
      "",
      "The entry looks complete and still rates every request at zero, because the usage never arrives in the unit it prices.",
      "",
      "| Model | Catalog prices | Vendor bills | Source |",
      "|-------|----------------|--------------|--------|",
      ...report.unitMismatch.map(
        (m) =>
          `| \`${m.modelId}\` | ${m.catalogUnits.join(", ")} | ${m.upstreamUnits.join(", ")} | ${m.source} |`,
      ),
    );
  }

  if (report.multiUnit.length > 0) {
    out.push(
      "",
      `### Priced in more than one unit (${report.multiUnit.length})`,
      "",
      "A request reporting both quantities is charged twice. Keep the token rates and drop the rest.",
      "",
      ...report.multiUnit.map((m) => `- \`${m.modelId}\`: ${m.units.join(", ")}`),
    );
  }

  if (report.drift.length > 0) {
    out.push(
      "",
      `### Hand-written rates that disagree with upstream (${report.drift.length})`,
      "",
      "The overlay wins at load time, so these bill as written. Confirm which side is right, then correct the overlay or retire the entry.",
      "",
      ...priceTable(report.drift),
    );
  }

  if (report.crossSource.length > 0) {
    out.push(
      "",
      `### The two price sources disagree (${report.crossSource.length})`,
      "",
      "One of them is wrong and the catalog imported one of them. Worst gap first.",
      "",
      ...priceTable(report.crossSource),
    );
  }

  if (report.overriding.length > 0) {
    out.push(
      "",
      `### Overlay entries overriding the base catalog (${report.overriding.length})`,
      "",
      "The overlay wins for these ids. Each one needs a reason to still exist; retire it once upstream is right.",
      "",
      ...report.overriding.map((id) => `- \`${id}\``),
    );
  }

  if (report.unrepresentable.length > 0) {
    out.push(
      "",
      `### Priced upstream, not expressible in the catalog (${report.unrepresentable.length})`,
      "",
      "Held back on purpose. Importing a partial rate would bill confidently and wrongly.",
      "",
      "| Model | Needs a catalog field for |",
      "|-------|---------------------------|",
      ...report.unrepresentable.map((u) => `| \`${u.id}\` | ${u.fields.join(", ")} |`),
    );
  }

  return out.join("\n");
}
