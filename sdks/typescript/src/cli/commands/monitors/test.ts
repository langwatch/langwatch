import chalk from "chalk";

import type { MonitorTestResult } from "@/client-sdk/services/monitors";

import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { nextLines, verdictLabel } from "./resultLines";
import {
  type MonitorTestFlags,
  nextWithoutMatches,
  quoted,
  readPickedTraces,
  readSubject,
  readTestLimits,
  readWindow,
  refuseMixedFlags,
  subjectFlagsText,
} from "./testFlags";
import {
  agreementLine,
  agreesLabel,
  hiddenTextLines,
  noRowsMessage,
  spendingLines,
  usdLabel,
  valueLine,
} from "./testLines";
import { testOnDataset } from "./testOnDataset";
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
  const isCompared = answer.agreement !== undefined;
  formatTable({
    data: answer.traces.map((trace) => ({
      Result: verdictLabel(trace),
      Stored: trace.previous ? verdictLabel(trace.previous) : "-",
      Same: agreesLabel(trace.agrees ?? null),
      Trace: sanitizeTerminalText(trace.traceId),
      Cost: costOf({ trace, limitUsd: answer.limitUsd }),
      Details: valueLine(trace.details ?? ""),
    })),
    headers: ["Result", ...(isCompared ? ["Stored", "Same"] : []), "Trace", "Cost", "Details"],
    colorMap: { Trace: chalk.green },
    emptyMessage: noRowsMessage(answer),
  });
  const agreement = answer.agreement
    ? [agreementLine({ ...answer.agreement, comparedWith: "stored results" })]
    : [];
  const hidden = hiddenTextLines({ ...answer, judged: true });
  for (const line of [...agreement, ...spendingLines(answer), ...hidden]) console.log(line);
};

/**
 * What carries on from the verdicts: the first trace that differs from its stored result, or the
 * topics. A query of its own is saved next, when "monitor create" takes its evaluator.
 */
const nextWithVerdicts = ({
  monitor,
  answer,
  flags,
}: {
  monitor: MonitorRow | undefined;
  answer: MonitorTestResult;
  flags: MonitorTestFlags;
}): string[] => {
  const { evaluatorId, evaluatorType, evaluatorVersion } = flags;
  if (monitor === undefined) {
    const canCreate =
      evaluatorId !== undefined && evaluatorType === undefined && evaluatorVersion === undefined;
    return canCreate ? [`langwatch monitor create <name>${subjectFlagsText(flags)}`] : [];
  }
  const isOwnJudge = evaluatorId === undefined && evaluatorType === undefined;
  if (isOwnJudge && monitor.checkType === TOPICS_TYPE) {
    return [`langwatch monitor topics ${monitor.id}`];
  }
  const differs = answer.traces.find(({ agrees }) => agrees === false);
  return differs ? [`langwatch trace get ${quoted(sanitizeTerminalText(differs.traceId))}`] : [];
};

const testOnTraces = async (
  reference: string | undefined,
  flags: MonitorTestFlags,
): Promise<CommandResult> => {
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
    isPaid: true,
    run: ({ service, saved }) => service.test({ ...saved, ...body }),
  });
  const next =
    answer.traces.length === 0
      ? [nextWithoutMatches({ monitorId: monitor?.id, flags })]
      : nextWithVerdicts({ monitor, answer, flags });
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

/**
 * Judges the newest traces a saved online evaluation or a query picks, beside the results a saved
 * one stored, or a dataset's rows beside their expected answers. Stores no result. The calls are
 * paid: the spending limit is the caller's to choose, so it is never filled in here.
 */
export const testMonitorCommand = async (
  reference: string | undefined,
  flags: MonitorTestFlags,
): Promise<CommandResult | void> => {
  refuseMixedFlags(flags);
  const { dataset } = flags;
  return dataset === undefined
    ? testOnTraces(reference, flags)
    : testOnDataset(reference, { ...flags, dataset });
};
