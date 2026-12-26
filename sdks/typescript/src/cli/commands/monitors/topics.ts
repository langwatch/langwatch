import chalk from "chalk";

import type { MonitorTopics } from "@/client-sdk/services/monitors";

import { formatTable } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { readMonitor, readWholeNumber } from "./monitorRead";
import { nextLines } from "./resultLines";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 400;

const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** The topics a topic evaluation put its items in, largest first, with the share resolved. */
export const monitorTopicsCommand = async (
  reference: string,
  options: { days?: string; outcome?: string } = {},
): Promise<CommandResult | void> => {
  const days =
    readWholeNumber({ flag: "days", value: options.days, max: MAX_DAYS }) ?? DEFAULT_DAYS;
  const { monitor, answer } = await readMonitor<MonitorRow, MonitorTopics>({
    reference,
    what: "topics",
    read: ({ service, monitor: { id } }) =>
      service.getTopics(id, { days, outcomeMonitorId: options.outcome }),
  });
  const { topics, outcome, totalItems } = answer;
  const next = [
    topics.length > 0
      ? `langwatch monitor results ${monitor.id} --latest`
      : `langwatch monitor topics ${monitor.id} --days 30`,
  ];
  return {
    data: { monitor: { id: monitor.id, name: monitor.name }, days, ...answer, next },
    table: () => {
      console.log();
      if (topics.length === 0) {
        console.log(chalk.gray(`  No topics in the last ${days} days.`));
      } else {
        console.log(`  ${chalk.gray(`${totalItems} items, the last ${days} days`)}`);
        formatTable({
          data: topics.map(({ name, items, share, resolved }) => ({
            Topic: name,
            Items: String(items),
            Share: percent(share),
            Resolved: resolved ? `${percent(resolved.share)} of ${resolved.judged}` : "",
          })),
          headers: ["Topic", "Items", "Share", "Resolved"],
          colorMap: { Topic: chalk.cyan },
        });
        if (outcome) {
          console.log(`  ${chalk.gray("Resolved reads")} ${outcome.name} (${outcome.monitorId})`);
        }
      }
      for (const line of nextLines(next)) console.log(line);
      console.log();
    },
  };
};
