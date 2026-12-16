import type { LLMModelEntry } from "@langwatch/model-provider-contract";

/** Providers whose own sync rule decides which of their models stay; carry-forward skips them. */
const SELF_RESOLVED_PROVIDERS = new Set(["doubleword"]);

/**
 * The previous catalog's entries no source lists any more, kept as they were: such a model
 * is often still served by its vendor and still in traces the catalog prices. Dropping a
 * model is a hand edit, never a side effect of the weekly sync.
 */
export function findDelistedModels({
  previous,
  generated,
  overlayIds,
}: {
  previous: Record<string, LLMModelEntry>;
  generated: Record<string, LLMModelEntry>;
  overlayIds: ReadonlySet<string>;
}): LLMModelEntry[] {
  return Object.entries(previous)
    .filter(
      ([id, entry]) =>
        !(id in generated) && !overlayIds.has(id) && !SELF_RESOLVED_PROVIDERS.has(entry.provider),
    )
    .map(([, entry]) => entry);
}
