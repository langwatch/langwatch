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
}: MonitorTestSpending): string => {
  const of = `${calls(judgeCalls)}${limitUsd === null ? "" : `, limit ${usdLabel(limitUsd)}`}`;
  if (totalCostUsd === null) return `unknown (${of})`;
  if (unknownCostCalls > 0) return `at least ${usdLabel(totalCostUsd)} (${of})`;
  return `${usdLabel(totalCostUsd)} (${of})`;
};

/** What a test cost, and in plain words what is not known of it. */
export const spendingLines = (
  spending: MonitorTestSpending,
  /** What alone limits calls whose cost cannot be read. */
  { rowCap }: { rowCap: string } = { rowCap: "--limit, the number of rows," },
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

/** One variable's value on one line, cut to what a terminal shows. */
export const valueLine = (value: unknown): string => {
  const text = sanitizeTerminalText(
    typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
  )
    .replaceAll(/\s+/g, " ")
    .trim();
  return text.length > VALUE_SHOWN ? `${text.slice(0, VALUE_SHOWN)}...` : text;
};

export const agreesLabel = (agrees: boolean | null): string => {
  if (agrees === null) return "-";
  return agrees ? "yes" : "no";
};
