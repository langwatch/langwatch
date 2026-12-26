import chalk from "chalk";

import type { MonitorBacktest, MonitorDatasetBacktest } from "@/client-sdk/services/monitors";

import { formatTable } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { refuseFlag } from "./queryFlags";
import { hiddenContentLines, nextLines, verdictLabel } from "./resultLines";
import {
  type MonitorTestFlags,
  readColumns,
  readJudge,
  readPickedTraces,
  readSubject,
  readTestLimits,
  readWindow,
} from "./testFlags";
import { agreesLabel, spendingLines, valueLine } from "./testLines";
import { refuseWithoutSubject, runMonitorTest } from "./testRun";

export interface MonitorBacktestFlags extends MonitorTestFlags {
  dataset?: string;
  column?: string[];
  expected?: string;
}

/** The flags that choose traces: a dataset backtest judges the dataset's rows. */
const TRACE_FLAGS = {
  query: "--query",
  queryFile: "--query-file",
  level: "--level",
  schedule: "--schedule",
  timezone: "--timezone",
  windowDays: "--window-days",
  days: "--days",
  traceIds: "--trace-ids",
  conversationIds: "--conversation-ids",
} as const satisfies Partial<Record<keyof MonitorBacktestFlags, string>>;

const refuseMixedFlags = (flags: MonitorBacktestFlags): void => {
  if (flags.dataset === undefined) {
    if (flags.column === undefined && flags.expected === undefined) return;
    refuseFlag("--column and --expected need --dataset", ["dataset"]);
  }
  const sent = (Object.keys(TRACE_FLAGS) as (keyof typeof TRACE_FLAGS)[]).filter(
    (name) => flags[name] !== undefined,
  );
  if (sent.length > 0) {
    refuseFlag(
      `${sent.map((name) => TRACE_FLAGS[name]).join(", ")} chooses traces. Leave it out with --dataset`,
      sent,
    );
  }
};

const resultOf = <Answer extends MonitorBacktest | MonitorDatasetBacktest>({
  monitor,
  answer,
  next,
  comparedWith,
  print,
}: {
  monitor: MonitorRow | undefined;
  answer: Answer;
  next: string[];
  /** What the verdicts are set beside, e.g. "stored results". */
  comparedWith: string;
  print: () => void;
}): CommandResult => {
  const { matched, compared } = answer.agreement;
  const agreement =
    compared === 0
      ? `no ${comparedWith} to compare with`
      : `${matched} of ${compared} match the ${comparedWith}`;
  return {
    data: {
      ...(monitor ? { monitor: { id: monitor.id, name: monitor.name } } : {}),
      ...answer,
      next,
    },
    table: () => {
      console.log();
      print();
      console.log(`  ${chalk.gray("Agreement:")} ${agreement}`);
      const lines = [...spendingLines(answer), ...hiddenContentLines(answer), ...nextLines(next)];
      for (const line of lines) console.log(line);
      console.log();
    },
  };
};

const backtestOnTraces = async (
  reference: string | undefined,
  flags: MonitorBacktestFlags,
): Promise<CommandResult> => {
  refuseWithoutSubject({ reference, flags, needsQuery: true, needsJudge: true });
  const body = {
    ...readSubject(flags),
    ...readTestLimits(flags),
    ...readWindow(flags.days),
    ...readPickedTraces(flags),
  };
  const { monitor, answer } = await runMonitorTest<MonitorBacktest>({
    reference,
    doing: "Judging past traces",
    action: "backtest the online evaluation",
    run: ({ service, saved }) => service.backtest({ ...saved, ...body }),
  });
  const differs = answer.rows.find(({ agrees }) => agrees === false);
  return resultOf({
    monitor,
    answer,
    next: differs ? [`langwatch trace get ${differs.traceId}`] : [],
    comparedWith: "stored results",
    print: () =>
      formatTable({
        data: answer.rows.map((row) => ({
          Result: verdictLabel(row),
          Stored: row.previous ? verdictLabel(row.previous) : "-",
          Same: agreesLabel(row.agrees),
          Trace: row.traceId,
          Details: valueLine(row.details ?? ""),
        })),
        headers: ["Result", "Stored", "Same", "Trace", "Details"],
        colorMap: { Trace: chalk.green },
        emptyMessage: "  The query matched no trace in this window, so nothing was judged.",
      }),
  });
};

const backtestOnDataset = async (
  reference: string | undefined,
  flags: MonitorBacktestFlags & { dataset: string },
): Promise<CommandResult> => {
  refuseWithoutSubject({ reference, flags, needsQuery: false, needsJudge: true });
  const body = {
    ...readJudge(flags),
    datasetId: flags.dataset,
    columns: readColumns(flags.column),
    ...(flags.expected === undefined ? {} : { expectedColumn: flags.expected }),
    ...readTestLimits(flags),
  };
  const { monitor, answer } = await runMonitorTest<MonitorDatasetBacktest>({
    reference,
    doing: "Judging the dataset's rows",
    action: "backtest on the dataset",
    run: ({ service, saved }) => service.backtestOnDataset({ ...saved, ...body }),
  });
  return resultOf({
    monitor,
    answer,
    next: [`langwatch dataset get ${flags.dataset}`],
    comparedWith: "expected answers",
    print: () =>
      formatTable({
        data: answer.rows.map((row) => ({
          Result: verdictLabel(row),
          Expected: valueLine(row.expected ?? "-"),
          Same: agreesLabel(row.agrees),
          Row: row.rowId,
          Details: valueLine(row.details ?? ""),
        })),
        headers: ["Result", "Expected", "Same", "Row", "Details"],
        colorMap: { Row: chalk.green },
        emptyMessage: "  The dataset has no rows, so nothing was judged.",
      }),
  });
};

/**
 * Judges past traces beside the results the saved evaluation stored, or a dataset's rows beside
 * their expected answers. Paid as `monitor test` is, and stores no evaluation result.
 */
export const backtestMonitorCommand = async (
  reference: string | undefined,
  flags: MonitorBacktestFlags,
): Promise<CommandResult | void> => {
  refuseMixedFlags(flags);
  const { dataset } = flags;
  return dataset === undefined
    ? backtestOnTraces(reference, flags)
    : backtestOnDataset(reference, { ...flags, dataset });
};
