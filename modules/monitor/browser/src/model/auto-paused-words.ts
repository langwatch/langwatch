/**
 * The words a monitor that paused itself is shown with, from the cause it recorded, or
 * the reason's text for a pause that recorded none.
 * Spec: modules/monitor/specs/monitor-auto-pause.feature
 */
import { evaluatorFailureHintOf, evaluatorFailureOf } from "@langwatch/evaluation-contract";
import { MONITOR_QUERY_REFUSED_CAUSE } from "@langwatch/monitor-contract";

/** Plan & billing, where a free organization upgrades to keep judging with Instant Evals. */
export const PLAN_AND_BILLING_HREF = "/settings/subscription";

const TOP_ERROR_LABEL = "Most common error:";

/** The organization's plan as the page read it; "unread" while loading, failed or not allowed. */
export type AutoPausedPlan = "free" | "paid" | "unread";

export type AutoPausedWords = Readonly<{
  badge: string;
  title: string;
  /** The reason as shown: a pause stored with the free words reads right for a paying plan. */
  reason: string;
  upgradeHref?: string;
  /** What to do about it, when it is more than fixing the cause. */
  fix?: string;
}>;

/** A stored free-budget error until the plan reads free: right for a free and a paying plan. */
const NEUTRAL_BUDGET_WORDS =
  "Your organization used up its Instant Evals budget. Pick another model for this evaluator to keep judging.";

const LIMIT_REACHED_WORDS = {
  badge: "Paused: Instant Evals limit reached",
  title: "Paused: your organization reached its Instant Evals limit",
} as const;

/**
 * The badge, notice title and shown reason for a pause, and where to upgrade when that fixes it.
 * The stored cause decides; the plan rewords a pause stored with the free words, which keep
 * their upgrade only once the plan reads free (ADR-174 decision 19).
 */
export function autoPausedWordsOf({
  reason,
  cause: storedCause,
  plan,
  stoppedAt,
}: {
  reason: string;
  /** From when nothing was judged, as the page writes a time. */
  stoppedAt?: string;
  /** The stored cause; null for a pause that recorded only its reason. */
  cause: string | null | undefined;
  plan: AutoPausedPlan;
}): AutoPausedWords {
  if (storedCause === MONITOR_QUERY_REFUSED_CAUSE) {
    return {
      badge: "Paused: hidden by privacy settings",
      title: "Paused: your privacy settings hide what it reads",
      reason: stoppedAt ? `${reason} Traces from around ${stoppedAt} on were not judged.` : reason,
      fix: "Change what it reads or the privacy rule, then save the evaluation or turn it back on here.",
    };
  }
  // Only the stored top error: the run counts before it ("413 of 444") could match another cause.
  const topError = reason.split(TOP_ERROR_LABEL)[1] ?? reason;
  const cause = storedCause ?? evaluatorFailureOf(topError).cause;
  if (cause === "evaluator_instant_evals_limit_reached") return { ...LIMIT_REACHED_WORDS, reason };
  if (cause === "evaluator_free_evals_used_up" && plan === "paid") {
    return { ...LIMIT_REACHED_WORDS, reason: topErrorReplaced({ reason, by: limitHint() }) };
  }
  if (cause === "evaluator_free_evals_used_up" && plan === "unread") {
    return {
      badge: "Paused automatically",
      title: "This online evaluation paused itself",
      reason: topErrorReplaced({ reason, by: NEUTRAL_BUDGET_WORDS }),
    };
  }
  if (cause === "evaluator_free_evals_used_up" && plan === "free") {
    return {
      badge: "Paused: free evals used up",
      title: "Paused: your free Instant Evals budget is used up",
      reason,
      upgradeHref: PLAN_AND_BILLING_HREF,
    };
  }
  return { badge: "Paused automatically", title: "This online evaluation paused itself", reason };
}

function limitHint(): string {
  return evaluatorFailureHintOf("evaluator_instant_evals_limit_reached");
}

/** A reason with its top error replaced; the whole reason when it names none. */
function topErrorReplaced({ reason, by }: { reason: string; by: string }): string {
  const at = reason.indexOf(TOP_ERROR_LABEL);
  return at === -1 ? by : `${reason.slice(0, at + TOP_ERROR_LABEL.length)} ${by}`;
}

/** A run's stored error as shown: the free words only once the plan reads free. */
export function limitWordsOf({
  text,
  cause = evaluatorFailureOf(text).cause,
  plan,
}: {
  text: string;
  /** The cause the run was stored with; absent, its text is read. */
  cause?: string | undefined;
  plan: AutoPausedPlan;
}): string {
  if (plan === "free" || cause !== "evaluator_free_evals_used_up") return text;
  return plan === "paid" ? limitHint() : NEUTRAL_BUDGET_WORDS;
}
