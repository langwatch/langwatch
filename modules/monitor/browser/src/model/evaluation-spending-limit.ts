/**
 * A test or a live run that stopped because a spending limit is used up: what ran out, in one plain
 * line, and the page that lifts it, or whom to ask when the member may not change it there.
 * Spec: modules/monitor/specs/evaluation-spending-limit.feature
 */
import {
  type EvaluatorFailureCause,
  evaluatorFailureHintOf,
  evaluatorFailureOf,
} from "@langwatch/evaluation-contract";

import { type AutoPausedPlan, PLAN_AND_BILLING_HREF } from "./auto-paused-words.ts";

export type SpendingLimit = Readonly<{
  /** What the run shows in place of "error". */
  label: string;
  /** What ran out, and for a member who may not lift it, whom to ask. */
  why: string;
  /** Where the member lifts it; absent when somebody else has to. */
  action?: Readonly<{ label: string; href: string }>;
  /** The run's own error, where it holds more than the words stored for this limit. */
  said?: string;
}>;

/** What a limit is read from: a run's outcome, the cause the server named and its stored text. */
export type LimitedRun = Readonly<{
  status: string;
  details?: string | null | undefined;
  failureCause?: string | undefined;
}>;

type LimitReading = Readonly<{
  plan: AutoPausedPlan;
  hasPermission: (permission: string) => boolean;
}>;

const NO_CREDITS = "No credits";

/** The causes that are a limit or budget used up, never a judge that failed. */
const LIMIT_CAUSES = [
  "evaluator_free_evals_used_up",
  "evaluator_instant_evals_limit_reached",
  "evaluator_credits_used_up",
  "evaluator_gateway_budget_reached",
  "evaluator_out_of_credit",
] as const satisfies readonly EvaluatorFailureCause[];
type LimitCause = (typeof LIMIT_CAUSES)[number];

/** The server's cause decides. Text is read only for a run stored before runs had a cause. */
function limitCauseOf({ status, details, failureCause }: LimitedRun): LimitCause | undefined {
  if (status !== "error") return undefined;
  const cause = failureCause ?? (details ? evaluatorFailureOf(details).cause : undefined);
  return LIMIT_CAUSES.find((limit) => limit === cause);
}

/** The words a run shows in place of "error", whoever reads it; undefined for any other run. */
export function limitLabelOf(run: LimitedRun): string | undefined {
  const cause = limitCauseOf(run);
  if (cause === undefined) return undefined;
  return cause === "evaluator_gateway_budget_reached" ? "Budget reached" : NO_CREDITS;
}

/** The line and the page of each limit, for a member who may lift it and for one who may not. */
function instantLimitOf({
  plan,
  hasPermission,
}: LimitReading): Pick<SpendingLimit, "why" | "action"> {
  if (plan === "free") {
    const why = "Your organization used up its free Instant Evals.";
    return hasPermission("subscription:upgrade")
      ? { why, action: { label: "Upgrade your plan", href: PLAN_AND_BILLING_HREF } }
      : { why: `${why} Ask an admin to upgrade the plan.` };
  }
  const why = "Your organization used up its Instant Evals budget.";
  return hasPermission("subscription:manage")
    ? { why, action: { label: "Open Plan & billing", href: PLAN_AND_BILLING_HREF } }
    : { why: `${why} Ask an admin to raise it in Plan & billing.` };
}

function otherLimitOf({
  cause,
  hasPermission,
}: Pick<LimitReading, "hasPermission"> & {
  cause: Exclude<
    LimitCause,
    "evaluator_free_evals_used_up" | "evaluator_instant_evals_limit_reached"
  >;
}): Pick<SpendingLimit, "why" | "action"> {
  if (cause === "evaluator_credits_used_up") {
    const why = "Your organization has no credits left for LangWatch models.";
    return hasPermission("subscription:manage")
      ? { why, action: { label: "Buy credits", href: PLAN_AND_BILLING_HREF } }
      : { why: `${why} Ask an admin to buy more.` };
  }
  if (cause === "evaluator_gateway_budget_reached") {
    const why = "An AI Gateway budget that pays for this evaluator is used up.";
    return hasPermission("gatewayBudgets:update")
      ? { why, action: { label: "Raise the budget", href: "/gateway/budgets" } }
      : { why: `${why} Ask an admin to raise it.` };
  }
  const why = "The account at your model provider is out of credit. Add credit there";
  return hasPermission("project:manage")
    ? {
        why: `${why}, or use another provider.`,
        action: { label: "Open Model providers", href: "/settings/model-providers" },
      }
    : { why: `${why}, or ask an admin to.` };
}

/** The run's own text, unless it only repeats the words every run of this cause is stored with. */
function saidFieldOf({
  details,
  cause,
}: {
  details: string | null | undefined;
  cause: LimitCause;
}): Pick<SpendingLimit, "said"> {
  const text = details?.trim() ?? "";
  return text === "" || text.includes(evaluatorFailureHintOf(cause)) ? {} : { said: text };
}

/** The limit that stopped a run, as this member reads it; undefined for any other run. */
export function spendingLimitOf({
  run,
  ...reading
}: LimitReading & { run: LimitedRun }): SpendingLimit | undefined {
  const cause = limitCauseOf(run);
  const label = limitLabelOf(run);
  if (cause === undefined || label === undefined) return undefined;
  if (cause === "evaluator_instant_evals_limit_reached") {
    return { label, ...instantLimitOf({ ...reading, plan: "paid" }) };
  }
  if (cause === "evaluator_free_evals_used_up") return { label, ...instantLimitOf(reading) };
  return {
    label,
    ...otherLimitOf({ cause, hasPermission: reading.hasPermission }),
    ...saidFieldOf({ details: run.details, cause }),
  };
}
