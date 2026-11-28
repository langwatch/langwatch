/** The words the operator reads for a suspension: its status, who ran it and what it changed. */

import type {
  ACCOUNT_SUSPENSION_STAYS_OFF,
  AccountSuspensionCounts,
  AccountSuspensionStatus,
  AccountSuspensionStep,
  AccountSuspensionView,
} from "@langwatch/account-suspension-contract";

export const STATUS_LABEL: Readonly<Record<AccountSuspensionStatus, string>> = {
  active: "Suspended",
  suspending: "Not finished",
  lifted: "Lifted",
};

export const STEP_LABEL: Readonly<Record<AccountSuspensionStep, string>> = {
  hold: "Hold the account",
  account: "Sign-in and sessions",
  api_keys: "API keys",
  virtual_keys: "Gateway keys",
  runners: "Workflow runners",
  triggers: "Triggers",
  memberships: "Memberships",
  audit: "Audit row",
};

/** Which agent ran it and who approved it, or the operator who ran it from this page. */
export function actorLine({ actor }: Pick<AccountSuspensionView, "actor">): string {
  if (actor.kind === "agent")
    return `Agent ${actor.requesterName}, approved by ${actor.operatorUserId}`;
  return `From Ops by ${actor.operatorUserId}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One line of what the suspension switched off, skipping what it found nothing of. */
export function changedLine(counts: AccountSuspensionCounts): string {
  const parts = [
    counts.apiKeys > 0 ? plural(counts.apiKeys, "API key", "API keys") : null,
    counts.virtualKeys > 0 ? plural(counts.virtualKeys, "gateway key", "gateway keys") : null,
    counts.triggers > 0 ? plural(counts.triggers, "trigger", "triggers") : null,
    counts.runners > 0 ? plural(counts.runners, "runner", "runners") : null,
    counts.memberships > 0 ? plural(counts.memberships, "membership", "memberships") : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Sign-in only" : `Sign-in, ${parts.join(", ")}`;
}

export const STAYS_OFF_LABEL: Readonly<
  Record<(typeof ACCOUNT_SUSPENSION_STAYS_OFF)[number], string>
> = {
  api_keys: "API keys",
  virtual_keys: "gateway keys",
  browser_sessions: "browser sessions",
  cli_logins: "CLI logins",
  triggers: "triggers",
};
