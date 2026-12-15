/**
 * Whether a trace's metrics are worth recording on its run: a role cost, a role latency or a
 * cost. Without any of them the trace has settled with nothing to say, so nothing is recorded.
 */
export function hasRunTraceMetrics({
  roleCosts,
  roleLatencies,
  totalCost,
}: {
  roleCosts: Record<string, number>;
  roleLatencies: Record<string, number>;
  totalCost: number | null;
}): boolean {
  return (
    Object.keys(roleCosts).length > 0 || Object.keys(roleLatencies).length > 0 || totalCost !== null
  );
}
