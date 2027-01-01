/**
 * What the card Langy shows before it switches online evaluations on, or lets them cost more,
 * says of them. Spec: specs/langy/langy-spending-confirmation.feature
 */
import { paidSettingsChangeWords } from "@langwatch/evaluator-contract";
import type { MonitorSpendingChange, MonitorSpendingPreview } from "@langwatch/monitor-contract";

/** The most template names one card lists before it counts the rest. */
const LISTED_NAMES = 3;

/** The longest title a card shows whole. */
const MAX_TITLE_LENGTH = 80;

/** What one online evaluation can cost, by the daily cap its runs are held to. */
export function dailyLimitSentence(dailyCapUsd: number | null): string {
  return dailyCapUsd ? `It stops at ${limit(dailyCapUsd)} a day.` : "It has no daily limit.";
}

/** What it is expected to cost a day, and nothing at all when no estimate is known. */
export function estimateSentence(
  estimated: MonitorSpendingPreview["estimated"],
): Readonly<{ estimate?: string }> {
  if (!estimated) return {};
  const { costPerDayUsd, isAtLeast } = estimated;
  const isTiny = costPerDayUsd > 0 && costPerDayUsd < 0.01;
  if (isTiny && !isAtLeast) return { estimate: "Under $0.01 a day." };
  return { estimate: `${isAtLeast ? "At least" : "About"} ${dollars(costPerDayUsd)} a day.` };
}

/** The changes one update makes, as they read before "for" and the online evaluation. */
export function changeWords(changes: readonly MonitorSpendingChange[]): string {
  const words = changes.flatMap(wordsOf);
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function wordsOf(change: MonitorSpendingChange): string | string[] {
  switch (change.kind) {
    case "daily_cap": {
      const from = limit(change.fromUsd);
      return change.toUsd === null
        ? `remove the daily limit of ${from}`
        : `raise the daily limit from ${from} to ${limit(change.toUsd)}`;
    }
    case "sample":
      return `raise the share of ${change.of} checked from ${percent(change.from)} to ${percent(change.to)}`;
    case "evaluator":
      return "change the evaluator";
    case "judge":
      return paidSettingsChangeWords(change);
    case "query":
      return "change the query";
    case "conditions":
      return change.isEmptied ? "remove the conditions" : "change the conditions";
    case "schedule":
      return change.to === "more_runs"
        ? "change the schedule to run more often"
        : "change the schedule to read more days each time";
    case "end_rule":
      return "judge conversations sooner or more often";
    case "trace_fields":
      return "send more of the trace to the judge";
    case "run_mode":
      return `change the run mode to ${change.to === "AS_GUARDRAIL" ? "guardrail" : "live traffic"}`;
  }
}

/** A daily limit to the last digit it holds, so two that differ never read the same. */
function limit(amount: number): string {
  const minimumFractionDigits = Number.isInteger(amount) ? 0 : 2;
  return `$${amount.toLocaleString("en-US", {
    minimumFractionDigits,
    maximumFractionDigits: 10,
    useGrouping: false,
  })}`;
}

/** Whole dollars without decimals, cents with two, and less than a cent as it is. */
function dollars(amount: number): string {
  if (Number.isInteger(amount)) return `$${amount}`;
  return `$${amount < 0.01 ? Number(amount.toPrecision(2)) : amount.toFixed(2)}`;
}

function percent(share: number): string {
  return `${Number((share * 100).toPrecision(3))}%`;
}

/** The templates by name, on one line a card shows whole: the names that fit, then the count. */
export function templatesTitle(names: readonly string[]): string {
  const shown = names.slice(0, LISTED_NAMES);
  const titles = shown.map((_, index) => {
    const listed = names.slice(0, index + 1);
    return `${listed.join(", ")}${othersOf(names.length - listed.length)}`;
  });
  const fitting = titles.findLast((title) => title.length <= MAX_TITLE_LENGTH);
  if (fitting !== undefined) return fitting;

  const others = othersOf(names.length - 1);
  return `${cutAtWord({ text: names[0] ?? "", length: MAX_TITLE_LENGTH - others.length })}${others}`;
}

/** What the templates can cost together: left out when none of them has a daily cap. */
export function templatesCost({
  count,
  dailyCapUsd,
}: {
  count: number;
  dailyCapUsd: number;
}): Readonly<{ cost?: string }> {
  if (dailyCapUsd <= 0) return {};
  if (count === 1) return { cost: dailyLimitSentence(dailyCapUsd) };
  return { cost: `Together they stop at ${limit(dailyCapUsd)} a day.` };
}

function othersOf(count: number): string {
  return count > 0 ? ` and ${count} more` : "";
}

/** The text up to its last whole word that leaves room for the ellipsis. */
function cutAtWord({ text, length }: { text: string; length: number }): string {
  const room = text.slice(0, length);
  const lastSpace = room.lastIndexOf(" ");
  return `${lastSpace > 0 ? room.slice(0, lastSpace) : room.slice(0, length - 1)}…`;
}
