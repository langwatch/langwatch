import chalk from "chalk";

import type { MonitorPreview } from "@/client-sdk/services/monitors";

import { sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { nextLines } from "./resultLines";
import {
  type MonitorTestFlags,
  nextWithoutMatches,
  readSubject,
  readTestLimits,
  readWindow,
  subjectFlagsText,
} from "./testFlags";
import { hiddenTextLines, valueLine } from "./testLines";
import { refuseWithoutSubject, runMonitorTest } from "./testRun";

const printPreview = (preview: MonitorPreview): void => {
  if (preview.traces.length === 0) {
    console.log(chalk.gray("  The query matched no trace in this window."));
  }
  for (const { traceId, conversationId, variables } of preview.traces) {
    const conversation = conversationId
      ? chalk.gray(` (conversation ${sanitizeTerminalText(conversationId)})`)
      : "";
    console.log(`  ${chalk.green(sanitizeTerminalText(traceId))}${conversation}`);
    for (const [name, value] of Object.entries(variables)) {
      console.log(`    ${chalk.gray(`${sanitizeTerminalText(name)}:`)} ${valueLine(value)}`);
    }
  }
  if (preview.hasMore) console.log(chalk.gray("  More traces match. Raise --limit to list them."));
  if (preview.cutToDays !== null) {
    console.log(chalk.gray(`  The project keeps traces for ${preview.cutToDays} days.`));
  }
  if (preview.checkedMatches !== undefined) {
    console.log(
      chalk.gray(`  The conditions were checked on the newest ${preview.checkedMatches} matches.`),
    );
  }
  for (const line of hiddenTextLines({ ...preview, judged: false })) console.log(line);
};

/**
 * The newest traces a saved online evaluation or a query picks, with the variables its evaluator
 * would read. Runs no judge and costs nothing.
 */
export const previewMonitorCommand = async (
  reference: string | undefined,
  flags: Omit<MonitorTestFlags, "limitUsd" | "traceIds" | "conversationIds">,
): Promise<CommandResult | void> => {
  refuseWithoutSubject({ reference, flags, needsQuery: true, needsJudge: false });
  const { limit } = readTestLimits({ limit: flags.limit });
  const body = {
    ...readSubject(flags),
    ...(limit === undefined ? {} : { limit }),
    ...readWindow(flags.days),
  };
  const { monitor, answer } = await runMonitorTest<MonitorPreview>({
    reference,
    doing: "Finding the traces it picks",
    action: "preview the traces",
    run: ({ service, saved }) => service.preview({ ...saved, ...body }),
  });
  const { days, evaluatorId, evaluatorType } = flags;
  const isJudgeMissing =
    monitor === undefined && evaluatorId === undefined && evaluatorType === undefined;
  const test = [
    `langwatch monitor test${monitor ? ` ${monitor.id}` : ""}${subjectFlagsText(flags)}`,
    ...(isJudgeMissing ? ["--evaluator-id <id>"] : []),
    ...(days === undefined ? [] : [`--days ${days}`]),
    ...(flags.limit === undefined ? [] : [`--limit ${flags.limit}`]),
    "--limit-usd <usd>",
  ].join(" ");
  const next =
    answer.traces.length === 0 ? [nextWithoutMatches({ monitorId: monitor?.id, flags })] : [test];
  return {
    data: {
      ...(monitor ? { monitor: { id: monitor.id, name: monitor.name } } : {}),
      ...answer,
      next,
    },
    table: () => {
      console.log();
      printPreview(answer);
      for (const line of nextLines(next)) console.log(line);
      console.log();
    },
  };
};
