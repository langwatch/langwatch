/**
 * A test or a backtest refused because a budget over the project is spent (ADR-275), in the words
 * the editor shows. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { format, Temporal, toDate } from "@langwatch/time";

function resetWordsOf(resumesAt: unknown): string {
  if (typeof resumesAt !== "string") return "Raise it to run again.";
  return `It resets on ${format(toDate(Temporal.Instant.from(resumesAt)), "d MMM yyyy, HH:mm")}.`;
}

/** The spent budget by its name, and when it resets. */
export function budgetWordsOf({
  budget,
  resumesAt,
}: {
  budget: unknown;
  resumesAt: unknown;
}): string {
  const named = typeof budget === "string" ? `The budget "${budget}"` : "A budget of this project";
  return `${named} is spent. ${resetWordsOf(resumesAt)}`;
}

/** Which budget is spent and when it resets; undefined for any other error. */
export function budgetSpentWordsOf(error: unknown): string | undefined {
  const handled = readHandledError(error);
  if (handled?.code !== "online_evaluation_test_budget_spent") return undefined;
  return budgetWordsOf({ budget: handled.meta.budget, resumesAt: handled.meta.resumesAt });
}
