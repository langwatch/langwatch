import chalk from "chalk";

import type { MonitorTestResult } from "@/client-sdk/services/monitors";

import { formatTable } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { hiddenContentLines, nextLines, verdictLabel } from "./resultLines";
import {
  type MonitorTestFlags,
  nextWithoutMatches,
  readPickedTraces,
  readSubject,
  readTestLimits,
  readWindow,
  subjectFlagsText,
} from "./testFlags";
import { spendingLines, usdLabel, valueLine } from "./testLines";
import { refuseWithoutSubject, runMonitorTest } from "./testRun";

const costOf = (trace: MonitorTestResult["traces"][number]): string => {
  if (trace.costUsd !== null) return usdLabel(trace.costUsd);
  return trace.status === "skipped" ? "-" : "unknown";
};

const printTest = (answer: MonitorTestResult): void => {
  formatTable({
    data: answer.traces.map((trace) => ({
      Result: verdictLabel(trace),
      Trace: trace.traceId,
      Cost: costOf(trace),
      Details: valueLine(trace.details ?? ""),
    })),
    headers: ["Result", "Trace", "Cost", "Details"],
    colorMap: { Trace: chalk.green },
    emptyMessage: "  The query matched no trace in this window, so nothing was judged.",
  });
  for (const line of [...spendingLines(answer), ...hiddenContentLines(answer)]) console.log(line);
};

/**
 * Judges the newest traces a saved online evaluation or a query picks, and stores no result. The
 * calls are paid: the spending limit is the caller's to choose, so it is never filled in here.
 */
export const testMonitorCommand = async (
  reference: string | undefined,
  flags: MonitorTestFlags,
): Promise<CommandResult | void> => {
  refuseWithoutSubject({ reference, flags, needsQuery: true, needsJudge: true });
  const body = {
    ...readSubject(flags),
    ...readTestLimits(flags),
    ...readWindow(flags.days),
    ...readPickedTraces(flags),
  };
  const { monitor, answer } = await runMonitorTest<MonitorTestResult>({
    reference,
    doing: "Judging the traces it picks",
    action: "test the online evaluation",
    run: ({ service, saved }) => service.test({ ...saved, ...body }),
  });
  const subject = `${monitor ? ` ${monitor.id}` : ""}${subjectFlagsText(flags)}`;
  const period = flags.days === undefined ? "" : ` --days ${flags.days}`;
  const next =
    answer.traces.length === 0
      ? [nextWithoutMatches({ monitorId: monitor?.id, flags })]
      : [`langwatch monitor backtest${subject}${period} --limit-usd <usd>`];
  return {
    data: {
      ...(monitor ? { monitor: { id: monitor.id, name: monitor.name } } : {}),
      ...answer,
      next,
    },
    table: () => {
      console.log();
      printTest(answer);
      for (const line of nextLines(next)) console.log(line);
      console.log();
    },
  };
};
