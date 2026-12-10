/**
 * Whose view grading reads a run's traces through: grading reads as the reporter sees.
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import {
  isSimulationMessageSnapshotEvent,
  isSimulationTextMessageEndEvent,
  type RunReporter,
  type SimulationProcessingEvent,
} from "@langwatch/scenario-contract";

/**
 * The run's one reporter and the trace ids its own events named, or the public when that reporter
 * is not known. Only those trace ids are read through the reporter's view.
 */
export type GradingReader =
  | { kind: "reporter"; reporter: RunReporter; traceIds: readonly string[] }
  | { kind: "public"; reason: PublicReadReason };

/** Why a run reads as the public: none of its reporters can lend it a view. */
export type PublicReadReason = "no reporter recorded" | "partially reported" | "mixed reporters";

export function gradingReaderOf(events: readonly SimulationProcessingEvent[]): GradingReader {
  const reported = events.flatMap((event) => {
    if (isSimulationMessageSnapshotEvent(event)) {
      return [{ reporter: event.data.reportedBy, traceIds: event.data.traceIds ?? [] }];
    }
    if (isSimulationTextMessageEndEvent(event)) {
      const { reportedBy, traceId } = event.data;
      return [{ reporter: reportedBy, traceIds: traceId ? [traceId] : [] }];
    }
    return [];
  });
  const reporters = reported.flatMap(({ reporter }) => (reporter ? [reporter] : []));
  const [first] = reporters;
  if (first === undefined) return { kind: "public", reason: "no reporter recorded" };
  if (reporters.length < reported.length) return { kind: "public", reason: "partially reported" };
  if (!reporters.every((reporter) => isSameReporter({ a: reporter, b: first }))) {
    return { kind: "public", reason: "mixed reporters" };
  }

  const traceIds = [...new Set(reported.flatMap((entry) => entry.traceIds))];
  return { kind: "reporter", reporter: first, traceIds };
}

function isSameReporter({ a, b }: { a: RunReporter; b: RunReporter }): boolean {
  if (a.type === "legacyProjectKey" || b.type === "legacyProjectKey") return a.type === b.type;
  return a.type === b.type && a.id === b.id;
}
