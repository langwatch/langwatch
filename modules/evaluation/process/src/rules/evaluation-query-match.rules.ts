/**
 * What a trace-level online evaluation's stored match plan asks of the arriving trace: one trace
 * filter, the reads it needs, and the evaluator mappings its variables name. Pure. ADR-239.
 */
import type { MappingState } from "@langwatch/dataset-contract";
import {
  deriveMonitorVariableBudget,
  joinMonitorConditionFilters,
  MONITOR_MATCH_PLAN_VERSION,
  type MonitorMatchPlan,
  type MonitorVariableSource,
} from "@langwatch/monitor-contract";

/** Why a plan judges nothing on the arriving trace, as the skipped run records it. */
export const QUERY_MATCH_SKIP = {
  noMatch: "The online evaluation's query did not match this trace",
  editorOff:
    "The online evaluation is defined by its query, which runs only while the online evaluations editor is on",
  microbatch: "The online evaluation's query runs in the one-minute micro-batch, not on arrival",
  queued: "The trace waits for the online evaluation's one-minute micro-batch",
  stale: "The online evaluation was saved before trace matching; save it again to run it",
  noTrace: "The trace could not be read to match the online evaluation's query",
  spansTruncated:
    "The trace has too many spans to match the online evaluation's query on all of them",
} as const;

/** One trace's mapping entry, as opposed to a conversation's. */
type TraceMapping = Exclude<MappingState["mapping"][string], { type: "thread" }>;

/** The mapping source the evaluator already reads for each variable source. */
const MAPPING_SOURCES: Readonly<Record<MonitorVariableSource, TraceMapping["source"]>> = {
  trace_input: "input",
  trace_output: "output",
  trace_id: "trace_id",
  conversation_id: "thread_id",
  trace_digest: "formatted_trace",
};

/** A streaming plan as the arriving trace runs it, or why it cannot. */
export type ArrivingTracePlan =
  | Readonly<{
      kind: "streaming";
      /** Every condition ANDed in the trace filter language; empty matches every trace. */
      filter: string;
      readsSpans: boolean;
      /** The evaluator's mappings from the query's variables; null keeps the monitor's own. */
      mappings: MappingState | null;
    }>
  | Readonly<{ kind: "skip"; reason: string }>;

/** The evaluator's mappings the query's variables give: none, some, or one without a source. */
type VariableMappings =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "mapped"; mappings: MappingState }>
  | Readonly<{ kind: "unsourced" }>;

function variableMappings(plan: MonitorMatchPlan): VariableMappings {
  if (plan.variables.length === 0) return { kind: "none" };
  const entries: [string, TraceMapping][] = [];
  for (const variable of plan.variables) {
    if (!variable.source) return { kind: "unsourced" };
    const budget =
      variable.source === "trace_digest" ? deriveMonitorVariableBudget(variable) : undefined;
    entries.push([
      variable.name,
      budget === undefined
        ? { source: MAPPING_SOURCES[variable.source] }
        : { source: MAPPING_SOURCES[variable.source], maxTokens: budget },
    ]);
  }
  return { kind: "mapped", mappings: { mapping: Object.fromEntries(entries), expansions: [] } };
}

/** The filter and reads of a stored trace-level plan; a plan this release cannot run skips. */
export function arrivingTracePlan(plan: MonitorMatchPlan): ArrivingTracePlan {
  if (plan.mode === "microbatch") return { kind: "skip", reason: QUERY_MATCH_SKIP.microbatch };
  const filters = plan.conditions.map((condition) => condition.filter);
  const mappings = variableMappings(plan);
  const runnable =
    plan.mode === "streaming" &&
    plan.version === MONITOR_MATCH_PLAN_VERSION &&
    plan.dependsOn.length === 0 &&
    mappings.kind !== "unsourced" &&
    filters.every((filter) => typeof filter === "string");
  if (!runnable) return { kind: "skip", reason: QUERY_MATCH_SKIP.stale };
  return {
    kind: "streaming",
    filter: joinMonitorConditionFilters(filters.filter((filter) => typeof filter === "string")),
    readsSpans: plan.reads.includes("spans"),
    mappings: mappings.kind === "mapped" ? mappings.mappings : null,
  };
}
