/**
 * The words a monitor that paused itself is shown with, from the reason it recorded.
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

/** The badge and notice title for a pause reason, and where to upgrade when that fixes it. */
export function autoPausedWordsOf(reason: string): AutoPausedWords {
  if (evaluatorFailureOf(reason).cause === "evaluator_free_evals_used_up") {
    return {
      badge: "Paused: free evals used up",
      title: "Paused: your free Instant Evals budget is used up",
      upgradeHref: PLAN_AND_BILLING_HREF,
    };
  }
  return { badge: "Paused automatically", title: "This online evaluation paused itself" };
}
