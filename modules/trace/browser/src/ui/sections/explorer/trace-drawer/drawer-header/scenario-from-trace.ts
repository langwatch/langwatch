import { traceContextChip } from "../../../../../behavior/langy/langy-context-chips.ts";
import type { TraceLangyAskRequest } from "../../../../../behavior/trace-host.ts";

/** What Langy is asked when the reader turns the open trace into an agent test. */
export const SCENARIO_FROM_TRACE_QUESTION =
  "Turn this trace into an agent test: create a scenario that replays the situation in it and checks the agent handles it well.";

/**
 * The ask the "Create scenario from trace" action hands Langy: the question, with the trace
 * attached as context so the agent reads it by id.
 * Spec: modules/trace/specs/trace-drawer-create-scenario.feature
 */
export function scenarioFromTraceRequest({ traceId }: { traceId: string }): TraceLangyAskRequest {
  const chip = traceContextChip(traceId);
  return {
    question: SCENARIO_FROM_TRACE_QUESTION,
    context: [{ kind: "trace", ref: traceId, label: chip.label }],
  };
}
