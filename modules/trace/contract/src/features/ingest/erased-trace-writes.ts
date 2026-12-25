import type { ErasedTraceIdsInput } from "../../trace.ts";

/** The one question a writer of trace rows asks trace. */
export interface ErasedTraceLookup {
  findErasedTraceIds(input: ErasedTraceIdsInput): Promise<string[]>;
}

/**
 * The items that name no trace deleted forever (ADR-217 §9), in order, for one lookup. A failed
 * lookup throws, so the write is retried instead of storing an erased trace again.
 */
export async function withoutErasedTraces<Item>({
  traces,
  projectId,
  items,
  traceIdsOf,
}: {
  traces: ErasedTraceLookup;
  projectId: string;
  items: readonly Item[];
  traceIdsOf: (item: Item) => readonly string[];
}): Promise<Item[]> {
  const traceIds = [...new Set(items.flatMap(traceIdsOf).filter((traceId) => traceId !== ""))];
  if (traceIds.length === 0) return [...items];
  const erased = new Set(
    await traces.findErasedTraceIds({ projectId, traceIds, throwOnFailure: true }),
  );
  return items.filter((item) => !traceIdsOf(item).some((traceId) => erased.has(traceId)));
}

/**
 * A pipeline's event admission for events whose data names its traces as `traceId` or `traceIds`:
 * one of an erased trace is neither stored nor projected, however late it runs.
 */
export function admitEventsOfKeptTraces(
  traces: ErasedTraceLookup,
): <Event extends { data: unknown }>(params: {
  tenantId: string;
  events: readonly Event[];
}) => Promise<Event[]> {
  return ({ tenantId, events }) =>
    withoutErasedTraces({
      traces,
      projectId: tenantId,
      items: events,
      traceIdsOf: ({ data }) => traceIdsNamedBy(data),
    });
}

function traceIdsNamedBy(data: unknown): string[] {
  if (typeof data !== "object" || data === null) return [];
  const one = "traceId" in data ? data.traceId : undefined;
  const many = "traceIds" in data && Array.isArray(data.traceIds) ? data.traceIds : [];
  return [one, ...many].filter((traceId) => typeof traceId === "string");
}
