import chalk from "chalk";

import type { MonitorTopics } from "@/client-sdk/services/monitors";

import { formatTable, sanitizeTerminalText } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import type { MonitorRow } from "./findMonitor";
import { readMonitor, readWholeNumber } from "./monitorRead";
import { refusal } from "./queryFlags";
import { nextLines } from "./resultLines";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 400;
/** The longer period to try when a shorter one has no topics. */
const LONGER_DAYS = 30;

const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** Refuses an outcome that judged none of the items: the server answers another one's share. */
const refuseUnreadOutcome = ({
  asked,
  answer: { topics, outcome, outcomes },
}: {
  asked: string | undefined;
  answer: MonitorTopics;
}): void => {
  if (asked === undefined || topics.length === 0 || outcome?.monitorId === asked) return;
  const usable = outcomes
    .map(({ monitorId, name }) => `${monitorId} (${sanitizeTerminalText(name)})`)
    .join(", ");
  throw refusal(
    `--outcome "${sanitizeTerminalText(asked)}" judged none of these items. ${usable ? `Pass one of these ids: ${usable}` : "Leave it out: no other online evaluation judged them"}`,
    ["outcome"],
  );
};

const printTopics = ({
  answer: { topics, outcome, totalItems },
  days,
}: {
  answer: MonitorTopics;
  days: number;
}): void => {
  if (topics.length === 0) {
    console.log(chalk.gray(`  No topics in the last ${days} days.`));
    return;
  }
  console.log(`  ${chalk.gray(`${totalItems} items, the last ${days} days`)}`);
  formatTable({
    data: topics.map(({ name, items, share, resolved }) => ({
      Topic: sanitizeTerminalText(name),
      Items: String(items),
      Share: percent(share),
      Resolved: resolved
        ? `${percent(resolved.share)} (${resolved.passed} of ${resolved.judged})`
        : "",
    })),
    headers: ["Topic", "Items", "Share", "Resolved"],
    colorMap: { Topic: chalk.cyan },
  });
  if (outcome) {
    console.log(
      `  ${chalk.gray("Resolved reads")} ${sanitizeTerminalText(outcome.name)} (${outcome.monitorId})`,
    );
  }
};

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
    read: async ({ service, monitor: { id } }) => {
      const read = await service.getTopics({ id, days, outcomeMonitorId: options.outcome });
      refuseUnreadOutcome({ asked: options.outcome, answer: read });
      return read;
    },
  });
  const { topics } = answer;
  const nextWithoutTopics =
    days < LONGER_DAYS
      ? `langwatch monitor topics ${monitor.id} --days ${LONGER_DAYS}`
      : `langwatch monitor get ${monitor.id}`;
  const next = [
    topics.length > 0
      ? `langwatch monitor results ${monitor.id} --latest${days === DEFAULT_DAYS ? "" : ` --days ${days}`}`
      : nextWithoutTopics,
  ];
  return {
    data: { monitor: { id: monitor.id, name: monitor.name }, days, ...answer, next },
    table: () => {
      console.log();
      printTopics({ answer, days });
      for (const line of nextLines(next)) console.log(line);
      console.log();
    },
  };
};
