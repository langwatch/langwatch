import chalk from "chalk";

import type { MonitorTestSpending } from "@/client-sdk/services/monitors";

import { sanitizeTerminalText } from "../../utils/formatting";

const VALUE_SHOWN = 160;

/** An amount in USD. One call often costs less than a cent, so a small amount keeps its digits. */
export const usdLabel = (amount: number): string => {
  if (amount === 0 || amount >= 1) return `${amount.toFixed(2)} USD`;
  const digits = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(amount);
  return `${digits} USD`;
};

const calls = (count: number): string => `${count} judge call${count === 1 ? "" : "s"}`;

const totalLabel = ({
  limitUsd,
  totalCostUsd,
  judgeCalls,
  unknownCostCalls,
  hasLateCosts,
}: MonitorTestSpending): string => {
  const of = `${calls(judgeCalls)}${limitUsd === null ? "" : `, limit ${usdLabel(limitUsd)}`}`;
  if (totalCostUsd === null) return `unknown (${of})`;
  if (unknownCostCalls > 0 || hasLateCosts) return `at least ${usdLabel(totalCostUsd)} (${of})`;
  return `${usdLabel(totalCostUsd)} (${of})`;
};

/** What a test cost, and in plain words what is not known of it. */
export const spendingLines = (
  spending: MonitorTestSpending,
  /** What alone limits calls whose cost cannot be read. */
  { rowCap }: { rowCap: string } = {
    rowCap: "the number of rows, which is --limit or the ids in --trace-ids,",
  },
): string[] => {
  const { unknownCostCalls, judgeCalls, stoppedAtLimit, hasLateCosts } = spending;
  const warn = (text: string) => `  ${chalk.yellow(text)}`;
  return [
    `  ${chalk.gray("Cost:")} ${totalLabel(spending)}`,
    ...(unknownCostCalls > 0
      ? [
          warn(
            `${unknownCostCalls} of ${judgeCalls} calls answered no cost, so what they cost is unknown. --limit-usd cannot stop such calls: only ${rowCap} caps them.`,
          ),
        ]
      : []),
    ...(stoppedAtLimit
      ? [warn("Stopped at --limit-usd: the rows marked skipped were not judged.")]
      : []),
    ...(hasLateCosts
      ? [warn("A call was still running when the request ended. Its cost is recorded later.")]
      : []),
  ];
};

const HIDDEN =
  "The project hides captured content from this API key, so the variables show no hidden text";

/** What a key that may not read captured content is told, and whether a judge ran without it. */
export const hiddenTextLines = ({
  contentHidden,
  judged,
}: {
  contentHidden?: true;
  judged: boolean;
}): string[] =>
  contentHidden
    ? [`  ${chalk.yellow(`${HIDDEN}${judged ? " and the judge did not read it" : ""}.`)}`]
    : [];

/** What to say when no row came back. Grouping the window into topics may still have cost. */
export const noRowsMessage = ({ judgeCalls }: MonitorTestSpending): string =>
  judgeCalls === 0
    ? "  No traces met the query and the conditions in this window, so nothing was judged."
    : "  No row to show for the traces asked for.";

/** One variable's value on one line, cut to what a terminal shows. */
export const valueLine = (value: unknown): string => {
  const text = sanitizeTerminalText(
    typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
  )
    .replaceAll(/\s+/g, " ")
    .trim();
  return text.length > VALUE_SHOWN ? `${text.slice(0, VALUE_SHOWN)}...` : text;
};

/** How many verdicts match what they are set beside, e.g. "stored results". */
export const agreementLine = ({
  matched,
  compared,
  comparedWith,
}: {
  matched: number;
  compared: number;
  comparedWith: string;
}): string => {
  const agreement =
    compared === 0
      ? `no ${comparedWith} to compare with`
      : `${matched} of ${compared} match the ${comparedWith}`;
  return `  ${chalk.gray("Agreement:")} ${agreement}`;
};

export const agreesLabel = (agrees: boolean | null): string => {
  if (agrees === null) return "-";
  return agrees ? "yes" : "no";
};
