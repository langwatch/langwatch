import chalk from "chalk";

import type { MonitorTestResult } from "@/client-sdk/services/monitors";

import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { nextLines, verdictLabel } from "./resultLines";
import {
  type MonitorTestFlags,
  nextWithoutMatches,
  readPickedTraces,
  readSubject,
  readTestLimits,
  readWindow,
  subjectFlagsText,
} from "./testFlags";
import { hiddenTextLines, noRowsMessage, spendingLines, usdLabel, valueLine } from "./testLines";
import { refuseWithoutSubject, runMonitorTest } from "./testRun";

const TOPICS_TYPE = "langwatch/topic_clustering";

/** One trace's cost. An answer without a limit is of an evaluator that costs nothing. */
const costOf = ({
  trace,
  limitUsd,
}: {
  trace: MonitorTestResult["traces"][number];
  limitUsd: number | null;
}): string => {
  if (trace.costUsd !== null) return usdLabel(trace.costUsd);
  if (trace.status === "skipped") return "-";
  return limitUsd === null ? usdLabel(0) : "unknown";
};

const printTest = (answer: MonitorTestResult): void => {
  formatTable({
    data: answer.traces.map((trace) => ({
      Result: verdictLabel(trace),
      Trace: sanitizeTerminalText(trace.traceId),
      Cost: costOf({ trace, limitUsd: answer.limitUsd }),
      Details: valueLine(trace.details ?? ""),
    })),
    headers: ["Result", "Trace", "Cost", "Details"],
    colorMap: { Trace: chalk.green },
    emptyMessage: noRowsMessage(answer),
  });
  const hidden = hiddenTextLines({ ...answer, judged: true });
  for (const line of [...spendingLines(answer), ...hidden]) console.log(line);
};

/**
 * What carries on from the verdicts. A backtest compares with what a saved evaluation stored, and
 * takes no topics; a query of its own is saved next, when `monitor create` takes its evaluator.
 */
const nextWithVerdicts = ({
  monitor,
  flags,
}: {
  monitor: MonitorRow | undefined;
  flags: MonitorTestFlags;
}): string[] => {
  const subject = subjectFlagsText(flags);
  const { evaluatorId, evaluatorType, evaluatorVersion, days } = flags;
  if (monitor === undefined) {
    const canCreate =
      evaluatorId !== undefined && evaluatorType === undefined && evaluatorVersion === undefined;
    return canCreate ? [`langwatch monitor create <name>${subject}`] : [];
  }
  if (evaluatorType === TOPICS_TYPE) return [];
  const isOwnJudge = evaluatorId === undefined && evaluatorType === undefined;
  if (isOwnJudge && monitor.checkType === TOPICS_TYPE) {
    return [`langwatch monitor topics ${monitor.id}`];
  }
  const period = days === undefined ? "" : ` --days ${days}`;
  return [`langwatch monitor backtest ${monitor.id}${subject}${period} --limit-usd <usd>`];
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
  const next =
    answer.traces.length === 0
      ? [nextWithoutMatches({ monitorId: monitor?.id, flags })]
      : nextWithVerdicts({ monitor, flags });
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
