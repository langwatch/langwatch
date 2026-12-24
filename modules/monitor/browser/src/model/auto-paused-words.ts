/**
 * The words a monitor that paused itself is shown with, from the cause it recorded, or
 * the reason's text for a pause that recorded none.
 * Spec: modules/monitor/specs/monitor-auto-pause.feature
 */
import { evaluatorFailureOf } from "@langwatch/evaluation-contract";

/** Plan & billing, where a free organization upgrades to keep judging with Instant Evals. */
const PLAN_AND_BILLING_HREF = "/settings/subscription";

export type AutoPausedWords = Readonly<{
  badge: string;
  title: string;
  upgradeHref?: string;
}>;

/** The badge and notice title for a pause, and where to upgrade when that fixes it. */
export function autoPausedWordsOf({
  reason,
  cause,
}: {
  reason: string;
  cause: string | null | undefined;
}): AutoPausedWords {
  // Only the stored top error: the run counts before it ("413 of 444") could match another cause.
  const topError = reason.split("Most common error:")[1] ?? reason;
  if ((cause ?? evaluatorFailureOf(topError).cause) === "evaluator_free_evals_used_up") {
    return {
      badge: "Paused: free evals used up",
      title: "Paused: your free Instant Evals budget is used up",
      upgradeHref: PLAN_AND_BILLING_HREF,
    };
  }
  return { badge: "Paused automatically", title: "This online evaluation paused itself" };
}
