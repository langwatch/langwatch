/**
 * The words a monitor that paused itself is shown with, from the cause it recorded, or
 * the reason's text for a pause that recorded none.
 * Spec: modules/monitor/specs/monitor-auto-pause.feature
 */
import { evaluatorFailureHintOf, evaluatorFailureOf } from "@langwatch/evaluation-contract";

/** Plan & billing, where a free organization upgrades to keep judging with Instant Evals. */
const PLAN_AND_BILLING_HREF = "/settings/subscription";

const TOP_ERROR_LABEL = "Most common error:";

/** The organization's plan as the page read it; "unknown" while unread or not readable. */
export type AutoPausedPlan = "free" | "paid" | "unknown";

export type AutoPausedWords = Readonly<{
  badge: string;
  title: string;
  /** The reason as shown: a pause stored with the free words reads right for a paying plan. */
  reason: string;
  upgradeHref?: string;
}>;

const LIMIT_REACHED_WORDS = {
  badge: "Paused: Instant Evals limit reached",
  title: "Paused: your organization reached its Instant Evals limit",
} as const;

/**
 * The badge, notice title and shown reason for a pause, and where to upgrade when that fixes it.
 * The stored cause decides; the plan only rewords a pause stored with the free words
 * (ADR-174 decision 19).
 */
export function autoPausedWordsOf({
  reason,
  cause: storedCause,
  plan,
}: {
  reason: string;
  /** The stored cause; null for a pause that recorded only its reason. */
  cause: string | null | undefined;
  plan: AutoPausedPlan;
}): AutoPausedWords {
  // Only the stored top error: the run counts before it ("413 of 444") could match another cause.
  const topError = reason.split(TOP_ERROR_LABEL)[1] ?? reason;
  const cause = storedCause ?? evaluatorFailureOf(topError).cause;
  if (cause === "evaluator_instant_evals_limit_reached") return { ...LIMIT_REACHED_WORDS, reason };
  // An unread plan counts as paying, as on the server: a payer is never offered an upgrade.
  if (cause === "evaluator_free_evals_used_up" && plan !== "free") {
    return { ...LIMIT_REACHED_WORDS, reason: limitReachedReasonOf(reason) };
  }
  if (cause === "evaluator_free_evals_used_up") {
    return {
      badge: "Paused: free evals used up",
      title: "Paused: your free Instant Evals budget is used up",
      reason,
      upgradeHref: PLAN_AND_BILLING_HREF,
    };
  }
  return { badge: "Paused automatically", title: "This online evaluation paused itself", reason };
}

/** A free-words reason with its top error replaced by the paying organization's words. */
function limitReachedReasonOf(reason: string): string {
  const hint = evaluatorFailureHintOf("evaluator_instant_evals_limit_reached");
  const at = reason.indexOf(TOP_ERROR_LABEL);
  return at === -1 ? hint : `${reason.slice(0, at + TOP_ERROR_LABEL.length)} ${hint}`;
}

/** A run's stored error as shown: a run stored with the free words reads right for a payer. */
export function limitWordsOf({ text, plan }: { text: string; plan: AutoPausedPlan }): string {
  if (plan === "free" || evaluatorFailureOf(text).cause !== "evaluator_free_evals_used_up") {
    return text;
  }
  return evaluatorFailureHintOf("evaluator_instant_evals_limit_reached");
}
