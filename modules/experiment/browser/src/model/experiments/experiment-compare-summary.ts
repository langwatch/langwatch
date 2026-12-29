import type { CompareColumn } from "./experiment-compare-column.ts";
import type { CompareRows } from "./experiment-compare-rows.ts";
import { blockersOf } from "./experiment-compare-verdict.ts";
import { formatMetricValue, metricNoun } from "./experiment-list-format.ts";

/** The one sentence above the grid, and the reasons behind it when nothing can be said. */
export type CompareSummary = {
  tone: "best" | "tie" | "blocked";
  title: string;
  reasons: string[];
};

const joined = (names: string[]) =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Why no scorer is shared: who scored nothing, and whatever else stands in the way. */
function noScorerReasons(ready: CompareColumn[]): string[] {
  const empty = ready.filter((column) => column.nothingScored);
  return [
    ...(empty.length > 0
      ? [`Nothing was scored for ${empty.map((column) => column.name).join(", ")}.`]
      : []),
    ...blockersOf(ready),
  ];
}

/** Which picks could not be read, by what failed: their runs or their setup. */
function failureReasons(failed: CompareColumn[]): string[] {
  const names = (state: CompareColumn["state"]) =>
    failed.filter((column) => column.state === state).map((column) => column.name);
  const runs = names("failed");
  const setups = names("setup-failed");
  return [
    ...(runs.length > 0 ? [`Could not load the runs of ${joined(runs)}.`] : []),
    ...(setups.length > 0 ? [`Could not load the setup of ${joined(setups)}.`] : []),
    "Retry in a failed column reads it again.",
  ];
}

/** What a comparison says: who leads, that nobody does, or why nothing can be ranked. */
export function compareSummaryOf({
  ready,
  failed = [],
  rows,
}: {
  ready: CompareColumn[];
  /** The picks whose runs or setup could not be read. */
  failed?: CompareColumn[];
  rows: CompareRows;
}): CompareSummary {
  const { primary } = rows;
  if (ready.length < 2 && failed.length > 0) {
    return {
      tone: "blocked",
      title: "Could not load enough to compare",
      reasons: failureReasons(failed),
    };
  }
  if (ready.length < 2) {
    return {
      tone: "blocked",
      title: "Nothing to compare yet",
      reasons: ["Pick at least two experiments that have a finished run."],
    };
  }
  if (!primary) {
    return {
      tone: "blocked",
      title: "No scorer in common, so these cannot be ranked",
      reasons: noScorerReasons(ready),
    };
  }
  const { verdict, metric } = primary;
  if (!verdict) {
    return {
      tone: "blocked",
      title: `${metric.label} is an average score, which is not ranked`,
      reasons: [],
    };
  }
  if (verdict.status === "blocked") {
    return {
      tone: "blocked",
      title: "These cannot be ranked against each other",
      reasons: verdict.reasons,
    };
  }
  if (verdict.status === "tie") {
    return {
      tone: "tie",
      title: `No clear winner on ${metric.label}: the gaps are within the noise`,
      reasons: [],
    };
  }
  const best = ready.filter((column) => verdict.bestIds.includes(column.id));
  const rates = best.map((column) =>
    formatMetricValue({ metric, value: primary.values[column.id]! }),
  );
  return {
    tone: "best",
    title: `${joined(best.map((column) => column.name))} ${best.length > 1 ? "lead" : "leads"} on ${metric.label} ${metricNoun(metric)}, ${joined(rates)}`,
    reasons: [],
  };
}
