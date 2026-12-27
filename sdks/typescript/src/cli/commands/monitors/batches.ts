import chalk from "chalk";

import type { MonitorBatches } from "@/client-sdk/services/monitors";

import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { levelLabel } from "./monitorLines";
import { readMonitor, readWholeNumber } from "./monitorRead";
import { hiddenContentLines, minuteOf, nextLines } from "./resultLines";

const MAX_BATCHES = 200;
const DEFAULT_BATCHES = 20;

/** Why there is nothing to list: another level has no batches, a new batch has not run. */
const emptyLine = (level: string | undefined): string =>
  level === undefined || level === "batch"
    ? "No batch has run yet. The schedule says when the next one does."
    : `This online evaluation runs at ${levelLabel(level)} level, so it has no batches. Read its results instead.`;

/** The periods a batch-level online evaluation read, newest first, with how each was judged. */
export const monitorBatchesCommand = async (
  reference: string,
  options: { limit?: string } = {},
): Promise<CommandResult | void> => {
  const limit =
    readWholeNumber({ flag: "limit", value: options.limit, max: MAX_BATCHES }) ?? DEFAULT_BATCHES;
  const { monitor, answer } = await readMonitor<MonitorRow & { level?: string }, MonitorBatches>({
    reference,
    what: "batches",
    read: ({ service, monitor: { id } }) => service.getBatches({ id, limit }),
  });
  const { batches, contentHidden } = answer;
  const next = [
    batches.length > 0
      ? `langwatch monitor results ${monitor.id} --latest`
      : `langwatch monitor get ${monitor.id}`,
  ];
  return {
    data: {
      monitor: { id: monitor.id, name: monitor.name },
      batches,
      ...(contentHidden ? { contentHidden } : {}),
      next,
    },
    table: () => {
      console.log();
      if (batches.length === 0) console.log(chalk.gray(`  ${emptyLine(monitor.level)}`));
      else {
        formatTable({
          data: batches.map((batch) => ({
            From: minuteOf(batch.periodStart),
            To: minuteOf(batch.periodEnd),
            Status: batch.status,
            Matched: String(batch.matched),
            Judged: batch.resultsGone ? "expired" : `${batch.judged} of ${batch.sent}`,
            Skipped: String(batch.skipped + batch.capped),
            Failed: String(batch.failed),
            Error: sanitizeTerminalText(batch.error ?? ""),
          })),
          headers: ["From", "To", "Status", "Matched", "Judged", "Skipped", "Failed", "Error"],
        });
        for (const line of hiddenContentLines(answer)) console.log(line);
      }
      for (const line of nextLines(next)) console.log(line);
      console.log();
    },
  };
};
