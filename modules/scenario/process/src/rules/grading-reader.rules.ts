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

/** The run's one reporter, or the public when that reporter is not known. */
export type GradingReader = { kind: "reporter"; reporter: RunReporter } | { kind: "public" };

const PUBLIC_READER: GradingReader = { kind: "public" };

/**
 * Every event that brings messages or trace ids into the run must name one and the same reporter.
 * An event naming none (recorded before reporters were) or a second reporter makes the run read
 * as the public, so no event lends its traces another reporter's view.
 */
export function gradingReaderOf(events: readonly SimulationProcessingEvent[]): GradingReader {
  const reporters = events.flatMap((event) =>
    isSimulationMessageSnapshotEvent(event) || isSimulationTextMessageEndEvent(event)
      ? [event.data.reportedBy]
      : [],
  );
  const [first] = reporters;
  if (first === undefined) return PUBLIC_READER;

  return reporters.every((reporter) => reporter !== undefined && isSameReporter(reporter, first))
    ? { kind: "reporter", reporter: first }
    : PUBLIC_READER;
}

function isSameReporter(a: RunReporter, b: RunReporter): boolean {
  if (a.type === "legacyProjectKey" || b.type === "legacyProjectKey") return a.type === b.type;
  return a.type === b.type && a.id === b.id;
}
