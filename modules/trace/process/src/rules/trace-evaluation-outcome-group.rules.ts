/**
 * The queue group of an evaluation's outcome: its tenant and trace, so a trace still waiting to be
 * stored holds back only outcomes of that trace. One that names no trace goes by its evaluation.
 */
export function evaluationOutcomeGroupOf(event: {
  tenantId: string;
  aggregateId: string;
  data: unknown;
}): string {
  const traceId =
    typeof event.data === "object" && event.data !== null && "traceId" in event.data
      ? event.data.traceId
      : undefined;
  const key = typeof traceId === "string" && traceId !== "" ? traceId : event.aggregateId;
  return `trace-evaluation-outcome:${event.tenantId}:${key}`;
}
