/**
 * What a listed facet shows a viewer: no name a data-privacy rule hides, and no event metric the
 * trace timeline hides.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type {
  CategoricalFacetDescriptor,
  DynamicKeysFacetDescriptor,
  Protections,
} from "@langwatch/trace-contract";

import { restrictedAttributeMatcher } from "../../../rules/trace-field-attributes.rules.ts";
import { isShownOnTimeline } from "../../read/rules/trace-read-redaction.rules.ts";

export type FacetTopValues = CategoricalFacetDescriptor["topValues"];
export type FacetTopKeys = DynamicKeysFacetDescriptor["topKeys"];

/** A facet of attribute names without the listed ones a rule hides, and a total without them. */
export function withoutRestrictedNames<
  F extends { topKeys?: FacetTopKeys; totalDistinct?: number },
>({ facet, protections }: { facet: F; protections: Protections }): F {
  const names = facet.topKeys ?? [];
  const isRestricted = restrictedAttributeMatcher(protections);
  const topKeys = names.filter(({ value }) => !isRestricted(value));
  const hidden = names.length - topKeys.length;
  if (hidden === 0) return facet;
  return { ...facet, topKeys, totalDistinct: (facet.totalDistinct ?? names.length) - hidden };
}

/**
 * A facet's top values with the event metrics the trace timeline hides from this viewer left out:
 * an event can record a tool's result as a metric.
 */
export function withoutHiddenEventMetrics({
  topValues,
  protections,
}: {
  topValues: FacetTopValues;
  protections: Protections;
}): FacetTopValues {
  return topValues.map(({ eventMetrics, ...entry }) => {
    const shown = (eventMetrics ?? []).flatMap(({ key, values }) => {
      const kept = values.filter(({ value }) =>
        isShownOnTimeline({ eventName: entry.value, key, value, protections }),
      );
      return kept.length > 0 ? [{ key, values: kept }] : [];
    });
    return shown.length > 0 ? { ...entry, eventMetrics: shown } : entry;
  });
}
