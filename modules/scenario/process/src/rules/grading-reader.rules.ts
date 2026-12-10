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
  | { kind: "public" };

const PUBLIC_READER: GradingReader = { kind: "public" };

/**
 * Every event that brings messages or trace ids into the run must name one and the same reporter.
 * An event naming none (recorded before reporters were) or a second reporter makes the run read
 * as the public, so no event lends its traces another reporter's view.
 */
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
  const first = reported[0]?.reporter;
  if (first === undefined) return PUBLIC_READER;
  const isOneReporter = reported.every(
    ({ reporter }) => reporter !== undefined && isSameReporter(reporter, first),
  );
  if (!isOneReporter) return PUBLIC_READER;

  const traceIds = [...new Set(reported.flatMap((entry) => entry.traceIds))];
  return { kind: "reporter", reporter: first, traceIds };
}

function isSameReporter(a: RunReporter, b: RunReporter): boolean {
  if (a.type === "legacyProjectKey" || b.type === "legacyProjectKey") return a.type === b.type;
  return a.type === b.type && a.id === b.id;
}
