import chalk from "chalk";

import type {
  MonitorLatestResult,
  MonitorResults,
  MonitorResultsSummary,
} from "@/client-sdk/services/monitors";

import { sanitizeTerminalText } from "../../utils/formatting";

const percent = (share: number): string => `${Math.round(share * 100)}%`;

const LABELS_SHOWN = 3;

/** The result an evaluation leads with, in words: its pass rate, mean score or labels. */
export const resultLabel = ({
  metric,
  totals,
}: Pick<MonitorResultsSummary, "metric" | "totals">): string => {
  if (metric === "pass_rate" && totals.passRate !== null) {
    return `${percent(totals.passRate)} passed (${totals.passed} of ${totals.passCount})`;
  }
  if (metric === "score" && totals.meanScore !== null) {
    return `mean score ${totals.meanScore.toFixed(2)} (${totals.scoreCount} scored)`;
  }
  if (metric === "label") {
    return totals.labels
      .slice(0, LABELS_SHOWN)
      .map(({ label, share }) => `${sanitizeTerminalText(label)} ${percent(share)}`)
      .join(", ");
  }
  return "no result yet";
};

export const costLabel = ({
  costUsd,
  costHidden,
}: {
  costUsd: number | null;
  costHidden?: true;
}): string => {
  if (costHidden) return "hidden, this API key lacks cost:view";
  if (costUsd === null) return "not recorded";
  return costUsd > 0 && costUsd < 0.01 ? "under 0.01 USD" : `${costUsd.toFixed(2)} USD`;
};

/** Why text is missing from an answer, or nothing when all of it is there. */
export const hiddenContentLines = (answer: { contentHidden?: true }): string[] =>
  answer.contentHidden
    ? [
        `  ${chalk.yellow("Details, errors and reasons are left out: the project hides captured content from this API key.")}`,
      ]
    : [];

/** One evaluation over a window: totals, versions, and the most frequent errors and skips. */
export const resultsLines = (results: MonitorResults): string[] => {
  const { totals, versions, failureReasons = [], lateTraces = 0 } = results;
  const line = (label: string, value: string) => `  ${chalk.gray(label.padEnd(9))} ${value}`;
  return [
    line("Result:", resultLabel(results)),
    line("Runs:", `${totals.runs} judged, ${totals.errors} errors, ${totals.skipped} skipped`),
    line("Cost:", costLabel({ costUsd: totals.costUsd, costHidden: results.costHidden })),
    ...(lateTraces > 0 ? [line("Late:", `${lateTraces} traces arrived too late to judge`)] : []),
    ...(versions.length > 1
      ? versions.map(({ version, totals: ofVersion }) =>
          line(
            version === null ? "No v.:" : `v${version}:`,
            `${resultLabel({ metric: results.metric, totals: ofVersion })}, ${ofVersion.runs} judged`,
          ),
        )
      : []),
    ...failureReasons.map(({ status, message, count }) =>
      line(
        status === "error" ? "Error:" : "Skipped:",
        `${count}x ${sanitizeTerminalText(message)}`,
      ),
    ),
    ...hiddenContentLines(results),
  ];
};

/** What one result answered: fail, pass, error or skipped, then its score and label. */
export const verdictLabel = ({
  status,
  passed,
  score,
  label,
}: Pick<MonitorLatestResult, "status" | "passed" | "score" | "label">): string => {
  if (status !== "processed") return status;
  const verdict = passed === null ? [] : [passed ? "pass" : "fail"];
  const scored = score === null ? [] : [String(Number(score.toFixed(2)))];
  return (
    [...verdict, ...scored, ...(label ? [sanitizeTerminalText(label)] : [])].join(" ") || "judged"
  );
};

/** Epoch milliseconds as a UTC minute. */
export const minuteOf = (epochMs: number): string =>
  `${new Date(epochMs).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The commands that carry on from an answer, one a line. */
export const nextLines = (next: readonly string[]): string[] =>
  next.length === 0
    ? []
    : ["", `  ${chalk.gray("Next:")}`, ...next.map((command) => `    ${chalk.cyan(command)}`)];
