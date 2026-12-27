import type { ProjectableTrace, Protections } from "@langwatch/trace-contract";

import {
  mapClickHouseEvaluationToTraceEvaluation,
  type ClickHouseEvaluationRunRow,
} from "../../../rules/trace-evaluation-mapping.rules.ts";
import {
  applyEventProtections,
  extractRedactionsForObject,
} from "../../read/rules/trace-read-redaction.rules.ts";

export function groupEvaluationsByTrace({
  traceIds,
  evalRows,
}: {
  traceIds: string[];
  evalRows: ClickHouseEvaluationRunRow[];
}): Record<string, ReturnType<typeof mapClickHouseEvaluationToTraceEvaluation>[]> {
  const grouped: Record<string, ReturnType<typeof mapClickHouseEvaluationToTraceEvaluation>[]> = {};
  for (const id of traceIds) grouped[id] = [];
  for (const row of evalRows) {
    if (row.TraceId && grouped[row.TraceId]) {
      grouped[row.TraceId]!.push(mapClickHouseEvaluationToTraceEvaluation(row));
    }
  }
  return grouped;
}

/** Events attach after the trace's protections ran, so they get the same blanking and scrubbing. */
export function attachProtectedEvents({
  traces,
  events,
  protections,
}: {
  traces: ProjectableTrace[];
  events: Map<string, NonNullable<ProjectableTrace["events"]>>;
  protections: Protections;
}): void {
  for (const trace of traces) {
    const redactions = new Set<string>([
      ...(!protections.canSeeCapturedInput ? extractRedactionsForObject(trace.input?.value) : []),
      ...(!protections.canSeeCapturedOutput ? extractRedactionsForObject(trace.output?.value) : []),
    ]);
    trace.events = (events.get(trace.trace_id) ?? []).map((event) =>
      applyEventProtections(event, protections, redactions),
    );
  }
}
