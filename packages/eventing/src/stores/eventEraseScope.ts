import { ValidationError } from "../services/errorHandling.ts";

/**
 * Narrows an aggregate erase, for an aggregate that outlives the erased traces (ADR-217 §12):
 * to the events naming one of `traceIds` at `traceIdPath` (JSON keys from the payload root), or
 * to the events with one of `eventIds`. Neither erases whole aggregates; both are refused.
 */
export interface EventEraseScope {
  readonly traceIdPath?: readonly string[] | undefined;
  readonly traceIds?: readonly string[] | undefined;
  readonly eventIds?: readonly string[] | undefined;
}

/** What one erase deletes: whole aggregates, their events naming traces, or named events. */
export type ResolvedEventEraseScope =
  | { readonly kind: "aggregates" }
  | {
      readonly kind: "traces";
      readonly traceIdPath: readonly string[];
      readonly traceIds: readonly string[];
    }
  | { readonly kind: "events"; readonly eventIds: readonly string[] };

/** The erase's scope; a half-named trace scope, or a trace scope with event ids, is refused. */
export function eventEraseScope({
  traceIdPath,
  traceIds,
  eventIds,
}: EventEraseScope): ResolvedEventEraseScope {
  const traces = eventEraseTraceScope({ traceIdPath, traceIds });
  if (traces && eventIds !== undefined) {
    throw new ValidationError({
      reason: "An erase names either traces or event ids, not both",
      field: "eventIds",
    });
  }
  if (traces) return { kind: "traces", ...traces };
  if (eventIds !== undefined) return { kind: "events", eventIds };
  return { kind: "aggregates" };
}

/** Whether an erase with this scope deletes the event, matched as the log's own delete does. */
export function isErasedBy({
  scope,
  eventId,
  payload,
}: {
  scope: ResolvedEventEraseScope;
  eventId: string;
  payload: unknown;
}): boolean {
  if (scope.kind === "aggregates") return true;
  if (scope.kind === "events") return scope.eventIds.includes(eventId);
  const traceId = payloadStringAt({ payload, path: scope.traceIdPath });
  return traceId !== undefined && scope.traceIds.includes(traceId);
}

/** True when a scoped erase names no trace or event, so it deletes nothing. */
export function erasesNothing(scope: ResolvedEventEraseScope): boolean {
  if (scope.kind === "traces") return scope.traceIds.length === 0;
  if (scope.kind === "events") return scope.eventIds.length === 0;
  return false;
}

/** The scope's fields, to pass an erase on unchanged. */
export function eventEraseScopeFields(scope: ResolvedEventEraseScope): EventEraseScope {
  if (scope.kind === "traces") return { traceIdPath: scope.traceIdPath, traceIds: scope.traceIds };
  if (scope.kind === "events") return { eventIds: scope.eventIds };
  return {};
}

function eventEraseTraceScope({
  traceIdPath,
  traceIds,
}: EventEraseScope): { traceIdPath: readonly string[]; traceIds: readonly string[] } | undefined {
  if (traceIdPath === undefined && traceIds === undefined) return undefined;
  if (traceIdPath === undefined || traceIds === undefined) {
    throw new ValidationError({
      reason: "An erase by trace names both the payload path and the trace ids",
      field: traceIdPath === undefined ? "traceIdPath" : "traceIds",
    });
  }
  if (traceIdPath.length === 0 || traceIdPath.some((key) => key.length === 0)) {
    throw new ValidationError({
      reason: "An erase by trace names the payload path of its trace id",
      field: "traceIdPath",
    });
  }
  return { traceIdPath, traceIds };
}

/** The strings a payload names at `path`, one or a list: a memory log finds as ClickHouse does. */
export function payloadStringsAt(input: { payload: unknown; path: readonly string[] }): string[] {
  const value = payloadValueAt(input);
  return (Array.isArray(value) ? value : [value]).filter((item) => typeof item === "string");
}

/** The string at `path` in a payload, or `undefined`: a memory log matches as ClickHouse does. */
export function payloadStringAt(input: {
  payload: unknown;
  path: readonly string[];
}): string | undefined {
  const value = payloadValueAt(input);
  return typeof value === "string" ? value : undefined;
}

function payloadValueAt({ payload, path }: { payload: unknown; path: readonly string[] }): unknown {
  let value: unknown = payload;
  for (const key of path) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    value = Reflect.get(value, key);
  }
  return value;
}
