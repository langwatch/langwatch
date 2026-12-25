import { api } from "../trace-api.ts";

type TraceRead = {
  projectId: string;
  traceId: string;
  occurredAtMs: number | undefined;
  /** The member that owns the trace on an aggregate (ADR-177 block F). */
  tenantId?: string | null;
};

/** A trace's span details and the read's cut, when its ceiling dropped spans. */
export function useSpansFullRead({
  projectId,
  traceId,
  occurredAtMs,
  tenantId,
  enabled = true,
}: TraceRead & { enabled?: boolean }) {
  return api.traces.spansFullWithTotal.useQuery(
    { projectId, traceId, occurredAtMs, ...(tenantId ? { tenantId } : {}) },
    { enabled },
  );
}

export function useTraceEventsRead({ projectId, traceId, occurredAtMs, tenantId }: TraceRead) {
  return api.traces.traceEvents.useQuery({
    projectId,
    traceId,
    occurredAtMs,
    ...(tenantId ? { tenantId } : {}),
  });
}

export function useTraceLogsRead({
  projectId,
  traceId,
  occurredAtMs,
  tenantId,
  enabled = true,
}: TraceRead & { enabled?: boolean }) {
  return api.traces.traceLogs.useQuery(
    { projectId, traceId, occurredAtMs, ...(tenantId ? { tenantId } : {}) },
    { enabled },
  );
}

export function useResourceInfoRead({ projectId, traceId, occurredAtMs, tenantId }: TraceRead) {
  return api.traces.resourceInfo.useQuery({
    projectId,
    traceId,
    occurredAtMs,
    ...(tenantId ? { tenantId } : {}),
  });
}
