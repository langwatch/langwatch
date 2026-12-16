/** The question the annotations list puts to Langy to turn what reviewers said into scenarios. */

/** A trace the question attaches, as Langy's context chip takes it. */
export type AnnotationScenarioContext = { kind: "trace"; ref: string; label: string };

/** At most this many traces ride along as chips; the question says how many there are in all. */
export const SCENARIO_ASK_MAX_TRACES = 20;

/**
 * Names the source ("these annotations") and the goal, as the scenarios skill reads it, and
 * attaches the annotated traces so Langy reads the notes rather than writing from labels.
 */
export function annotationScenarioAsk({ traceIds }: { traceIds: readonly string[] }): {
  question: string;
  context: AnnotationScenarioContext[];
} {
  const attached = traceIds.slice(0, SCENARIO_ASK_MAX_TRACES);
  const traces =
    traceIds.length === 1 ? "1 annotated trace" : `${traceIds.length} annotated traces`;
  const more =
    traceIds.length > attached.length
      ? ` The first ${attached.length} are attached; read the rest from the annotations list.`
      : "";

  return {
    question: `Create agent tests (scenarios) from these annotations on ${traces}. Read each trace and its annotation comments first, then turn each distinct problem the reviewers point out into one scenario.${more}`,
    context: attached.map((traceId) => ({
      kind: "trace",
      ref: traceId,
      label: `Trace ${traceId.slice(0, 8)}`,
    })),
  };
}
