import chalk from "chalk";

import type { MonitorLatestResults, MonitorResults } from "@/client-sdk/services/monitors";

import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { readMonitor, readWholeNumber } from "./monitorRead";
import { hiddenContentLines, minuteOf, nextLines, resultsLines, verdictLabel } from "./resultLines";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 400;
const MAX_LATEST = 50;

interface MonitorResultsFlags {
  days?: string;
  latest?: boolean;
  failed?: boolean;
  limit?: string;
}

const printLatest = (answer: MonitorLatestResults): void => {
  if (answer.results.length === 0) {
    console.log(chalk.gray("  No results in this window."));
    return;
  }
  formatTable({
    data: answer.results.map((result) => ({
      Result: verdictLabel(result),
      Trace: result.traceId,
      Judged: minuteOf(result.occurredAt),
      Details: sanitizeTerminalText(result.details ?? result.traceName ?? ""),
    })),
    headers: ["Result", "Trace", "Judged", "Details"],
    colorMap: { Trace: chalk.green },
  });
  for (const line of hiddenContentLines(answer)) console.log(line);
};

const overviewNext = ({
  id,
  days,
  results,
}: {
  id: string;
  days: number;
  results: MonitorResults;
}) => {
  const { runs, errors, skipped, passed, passCount } = results.totals;
  if (runs + errors + skipped === 0) return [`langwatch monitor get ${id}`];
  const over = days === DEFAULT_DAYS ? "" : ` --days ${days}`;
  const hasFailures = errors > 0 || passCount > passed;
  return [`langwatch monitor results ${id}${hasFailures ? " --failed" : " --latest"}${over}`];
};

/** The newest results, each with its trace; only the failed ones when asked. */
const latestResults = async ({
  reference,
  days,
  limit,
  failed,
}: {
  reference: string;
  days: number;
  limit: number | undefined;
  failed: boolean;
}): Promise<CommandResult> => {
  const { monitor, answer } = await readMonitor<MonitorRow, MonitorLatestResults>({
    reference,
    what: "latest results",
    read: ({ service, monitor: { id } }) =>
      service.getLatestResults({ id, days, limit, ...(failed ? { failed } : {}) }),
  });
  const [first] = answer.results;
  const next = first
    ? [`langwatch trace get ${first.traceId}`]
    : [`langwatch monitor results ${monitor.id}`];
  return {
    data: { monitor: { id: monitor.id, name: monitor.name }, days, ...answer, next },
    table: () => {
      console.log();
      printLatest(answer);
      for (const line of nextLines(next)) console.log(line);
      console.log();
    },
  };
};

/**
 * What an online evaluation answered over the last days, or its newest results. The same figures
 * as its Results tab, under the API key's own view of cost and captured content.
 */
export const monitorResultsCommand = async (
  reference: string,
  options: MonitorResultsFlags = {},
): Promise<CommandResult | void> => {
  const days =
    readWholeNumber({ flag: "days", value: options.days, max: MAX_DAYS }) ?? DEFAULT_DAYS;
  const limit = readWholeNumber({ flag: "limit", value: options.limit, max: MAX_LATEST });
  const failed = options.failed === true;
  if (failed || options.latest === true || limit !== undefined) {
    return latestResults({ reference, days, limit, failed });
  }

  const { monitor, answer } = await readMonitor<MonitorRow, MonitorResults>({
    reference,
    what: "results",
    read: ({ service, monitor: { id } }) => service.getResults({ id, days }),
  });
  const next = overviewNext({ id: monitor.id, days, results: answer });
  return {
    data: { monitor: { id: monitor.id, name: monitor.name }, days, ...answer, next },
    table: () => {
      console.log();
      console.log(`  ${chalk.gray(`The last ${days} day${days === 1 ? "" : "s"}`)}`);
      for (const line of [...resultsLines(answer), ...nextLines(next)]) console.log(line);
      console.log();
    },
  };
};
