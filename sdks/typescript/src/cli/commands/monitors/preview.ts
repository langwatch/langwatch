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

/** The most traces one preview lists. */
const PREVIEW_MAX = 50;

/** The matches the conditions were checked on, when none met them and older ones were not read. */
const checkedInVain = ({ traces, hasMore, checkedMatches }: MonitorPreview): number | undefined =>
  traces.length === 0 && hasMore ? checkedMatches : undefined;

const emptyLines = (preview: MonitorPreview): string[] => {
  const checked = checkedInVain(preview);
  if (checked === undefined) return ["No traces met the query and the conditions in this window."];
  return [
    `None of the newest ${checked} traces the query matches met the conditions.`,
    "Older ones were not checked. Put the condition in the query, or change --only-when.",
  ];
};

const moreLines = ({ traces, hasMore, checkedMatches }: MonitorPreview): string[] => {
  const checked =
    checkedMatches === undefined || traces.length === 0
      ? []
      : [`The conditions were checked on the newest ${checkedMatches} matches.`];
  if (!hasMore || traces.length === 0) return checked;
  return traces.length < PREVIEW_MAX
    ? ["More traces match. Raise --limit to list them.", ...checked]
    : [
        `More traces match, and a preview lists ${PREVIEW_MAX} at most. Narrow the query or --days.`,
        ...checked,
      ];
};

const printPreview = (preview: MonitorPreview): void => {
  const print = (line: string) => console.log(chalk.gray(`  ${line}`));
  if (preview.traces.length === 0) emptyLines(preview).forEach(print);
  for (const { traceId, conversationId, variables } of preview.traces) {
    const conversation = conversationId
      ? chalk.gray(` (conversation ${sanitizeTerminalText(conversationId)})`)
      : "";
    console.log(`  ${chalk.green(sanitizeTerminalText(traceId))}${conversation}`);
    for (const [name, value] of Object.entries(variables)) {
      console.log(`    ${chalk.gray(`${sanitizeTerminalText(name)}:`)} ${valueLine(value)}`);
    }
  }
  moreLines(preview).forEach(print);
  if (preview.cutToDays !== null) {
    print(`The project keeps traces for ${preview.cutToDays} days.`);
  }
  for (const line of hiddenTextLines({ ...preview, judged: false })) console.log(line);
};

/**
 * The newest traces a saved online evaluation or a query picks, with the variables its evaluator
 * would read. Runs no judge and costs nothing.
 */
export const previewMonitorCommand = async (
  reference: string | undefined,
  flags: Omit<
    MonitorTestFlags,
    "limitUsd" | "traceIds" | "conversationIds" | "dataset" | "column" | "expected"
  >,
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
  const canWiden = checkedInVain(answer) === undefined;
  const next =
    answer.traces.length === 0
      ? [nextWithoutMatches({ monitorId: monitor?.id, flags, canWiden })]
      : [test];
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
