/**
 * The dependency graph of a project's online evaluations: an evaluation whose query reads another
 * evaluation's result runs after it. Pure, shared by the save check, the runtime and the editor.
 * ADR-249.
 */

/**
 * The variables a run after another evaluation reads that evaluation's result from: its label,
 * verdict or score as text, and its details. A query variable under the same name wins.
 */
export const MONITOR_UPSTREAM_VARIABLES = ["upstream_result", "upstream_details"] as const;

/** The longest chain of evaluations, each running after the one before it. */
export const MONITOR_DEPENDENCY_CHAIN_MAX = 3;

/** Each evaluation's id and the evaluations it runs after, from its match plan's runsAfter. */
export type MonitorDependencyGraph = ReadonlyMap<string, readonly string[]>;

/** The match plan as far as running after another evaluation goes. */
export type MonitorRunsAfterPlan =
  | Readonly<{ runsAfter?: readonly string[] | undefined }>
  | null
  | undefined;

/**
 * The evaluations a plan runs after. The one read of it: the save check, the runtime and the
 * editor all ask this. A plan derived before ADR-249 carries none, so it runs as before.
 */
export function monitorRunsAfterOf(plan: MonitorRunsAfterPlan): readonly string[] {
  return plan?.runsAfter ?? [];
}

export function monitorDependencyGraphOf(
  monitors: readonly Readonly<{ id: string; matchPlan?: MonitorRunsAfterPlan }>[],
): Map<string, readonly string[]> {
  return new Map(monitors.map((monitor) => [monitor.id, monitorRunsAfterOf(monitor.matchPlan)]));
}

/** A graph with one evaluation's edges set to `dependsOn`. */
export function withMonitorDependencies({
  graph,
  monitorId,
  dependsOn,
}: {
  graph: MonitorDependencyGraph;
  monitorId: string;
  dependsOn: readonly string[];
}): Map<string, readonly string[]> {
  return new Map([...graph, [monitorId, dependsOn]]);
}

/** Which evaluations run right after each one: the graph's edges turned around. */
function dependentsOf(graph: MonitorDependencyGraph): Map<string, string[]> {
  const turned = new Map<string, string[]>();
  for (const [id, upstreams] of graph) {
    for (const upstream of upstreams) turned.set(upstream, [...(turned.get(upstream) ?? []), id]);
  }
  return turned;
}

/**
 * The longest walk from `start` along `next`, counting `start`; Infinity when a walk meets an
 * evaluation it is still inside, which is a loop.
 */
function longestWalk({
  start,
  next,
}: {
  start: string;
  next: (id: string) => readonly string[];
}): number {
  const done = new Map<string, number>();
  const inside = new Set<string>();
  const visit = (id: string): number => {
    const known = done.get(id);
    if (known !== undefined) return known;
    if (inside.has(id)) return Number.POSITIVE_INFINITY;
    inside.add(id);
    let longest = 0;
    for (const following of next(id)) longest = Math.max(longest, visit(following));
    inside.delete(id);
    done.set(id, longest + 1);
    return longest + 1;
  };
  return visit(start);
}

/**
 * The evaluation's place in its longest chain: 1 when it runs after nothing, 2 after one, and so
 * on. Infinity when the evaluations it runs after loop.
 */
export function monitorChainPlace({
  graph,
  monitorId,
}: {
  graph: MonitorDependencyGraph;
  monitorId: string;
}): number {
  return longestWalk({ start: monitorId, next: (id) => graph.get(id) ?? [] });
}

/** Whether `upstreamId` runs after `monitorId`, at any distance, or is it. */
export function runsAfterMonitor({
  graph,
  monitorId,
  upstreamId,
}: {
  graph: MonitorDependencyGraph;
  monitorId: string;
  upstreamId: string;
}): boolean {
  const seen = new Set<string>();
  const pending = [upstreamId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (id === monitorId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...(graph.get(id) ?? []));
  }
  return false;
}

/**
 * Whether the evaluation can run after `dependsOn`: it can, or a loop and who closes it, or a
 * chain too long.
 */
export type MonitorDependencyCheck =
  | Readonly<{ kind: "savable" }>
  | Readonly<{ kind: "cycle"; through: string }>
  | Readonly<{ kind: "too_deep"; length: number }>;

/**
 * Whether saving `monitorId` to run after `dependsOn` closes a loop, or makes any chain through it
 * longer than {@link MONITOR_DEPENDENCY_CHAIN_MAX}. A loop elsewhere in the graph that this one
 * reaches counts as a chain without end.
 */
export function monitorDependencyCheck({
  graph,
  monitorId,
  dependsOn,
}: {
  graph: MonitorDependencyGraph;
  monitorId: string;
  dependsOn: readonly string[];
}): MonitorDependencyCheck {
  const next = withMonitorDependencies({ graph, monitorId, dependsOn });
  const through = dependsOn.find((upstreamId) =>
    runsAfterMonitor({ graph: next, monitorId, upstreamId }),
  );
  if (through !== undefined) return { kind: "cycle", through };
  const after = dependentsOf(next);
  const up = monitorChainPlace({ graph: next, monitorId });
  const down = longestWalk({ start: monitorId, next: (id) => after.get(id) ?? [] });
  const length = up + down - 1;
  return length > MONITOR_DEPENDENCY_CHAIN_MAX ? { kind: "too_deep", length } : { kind: "savable" };
}
