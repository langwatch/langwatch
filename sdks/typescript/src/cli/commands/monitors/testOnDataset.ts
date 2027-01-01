import chalk from "chalk";

import type { MonitorDatasetTest } from "@/client-sdk/services/monitors";

import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { nextLines, verdictLabel } from "./resultLines";
import { type MonitorTestFlags, quoted, readColumns, readJudge, readTestLimits } from "./testFlags";
import { agreementLine, agreesLabel, spendingLines, valueLine } from "./testLines";
import { refuseWithoutSubject, runMonitorTest } from "./testRun";

const printRows = ({ rows }: MonitorDatasetTest): void =>
  formatTable({
    data: rows.map((row) => ({
      Result: verdictLabel(row),
      Expected: valueLine(row.expected ?? "-"),
      Same: agreesLabel(row.agrees),
      Row: sanitizeTerminalText(row.rowId),
      Details: valueLine(row.details ?? ""),
    })),
    headers: ["Result", "Expected", "Same", "Row", "Details"],
    colorMap: { Row: chalk.green },
    emptyMessage: "  The dataset has no rows, so nothing was judged.",
  });

/** Judges a dataset's rows beside their expected answers. Paid, as a test on traces is. */
export const testOnDataset = async (
  reference: string | undefined,
  flags: MonitorTestFlags & { dataset: string },
): Promise<CommandResult> => {
  refuseWithoutSubject({ reference, flags, needsQuery: false, needsJudge: true });
  const body = {
    ...readJudge(flags),
    datasetId: flags.dataset,
    columns: readColumns(flags.column),
    ...(flags.expected === undefined ? {} : { expectedColumn: flags.expected }),
    ...readTestLimits(flags),
  };
  const { monitor, answer } = await runMonitorTest<MonitorDatasetTest>({
    reference,
    doing: "Judging the dataset's rows",
    action: "test on the dataset",
    isPaid: true,
    run: ({ service, saved }) => service.testOnDataset({ ...saved, ...body }),
  });
  const next = [`langwatch dataset get ${quoted(flags.dataset)}`];
  return {
    data: {
      ...(monitor ? { monitor: { id: monitor.id, name: monitor.name } } : {}),
      ...answer,
      next,
    },
    table: () => {
      console.log();
      printRows(answer);
      const agreement = agreementLine({ ...answer.agreement, comparedWith: "expected answers" });
      const spending = spendingLines(answer, { rowCap: "the number of rows, which is --limit," });
      for (const line of [agreement, ...spending, ...nextLines(next)]) {
        console.log(line);
      }
      console.log();
    },
  };
};
