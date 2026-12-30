/** A public-API save's stated query: blank as absent, and never beside another condition. */
import {
  hasActionableTriggerFilters,
  TriggerQueryConflictError,
} from "@langwatch/automation-contract";

/** Blank collapses to absent, as a blank filterQuery does. */
export function normaliseStatedQuery(query: string | null | undefined): string | null | undefined {
  if (query === undefined || query === null) return query;
  return query.trim() === "" ? null : query;
}

/** A query is the whole condition: refuse it beside another one rather than pick a winner. */
export function assertQueryStandsAlone(input: {
  filterQuery: string | null | undefined;
  filters: Record<string, unknown> | undefined;
  customGraphId: string | null | undefined;
  report: unknown;
}): void {
  if ((input.filterQuery ?? "").trim() !== "") {
    throw new TriggerQueryConflictError({ field: "filterQuery" });
  }
  if (input.filters !== undefined && hasActionableTriggerFilters(input.filters)) {
    throw new TriggerQueryConflictError({ field: "filters" });
  }
  if (input.customGraphId) throw new TriggerQueryConflictError({ field: "customGraphId" });
  if (input.report) throw new TriggerQueryConflictError({ field: "report" });
}
