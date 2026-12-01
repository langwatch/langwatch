/** The words the operator reads for a suspension: its status, who ran it and what it changed. */

import type {
  ACCOUNT_SUSPENSION_STAYS_OFF,
  AccountSuspensionBatchResult,
  AccountSuspensionCounts,
  AccountSuspensionStatus,
  AccountSuspensionStep,
  AccountSuspensionView,
} from "@langwatch/account-suspension-contract";

export const STATUS_LABEL: Readonly<Record<AccountSuspensionStatus, string>> = {
  active: "Suspended",
  suspending: "Not finished",
  failed: "Failed",
  lifting: "Lift not finished",
  lifted: "Lifted",
};

export const STEP_LABEL: Readonly<Record<AccountSuspensionStep, string>> = {
  hold: "Hold the account",
  account: "Sign-in and sessions",
  api_keys: "API keys",
  legacy_keys: "Legacy project keys",
  virtual_keys: "Gateway keys",
  attributed_virtual_keys: "Their gateway keys in shared organizations",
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
    counts.legacyProjectKeys > 0
      ? plural(counts.legacyProjectKeys, "legacy project key", "legacy project keys")
      : null,
    counts.virtualKeys + counts.attributedVirtualKeys > 0
      ? plural(counts.virtualKeys + counts.attributedVirtualKeys, "gateway key", "gateway keys")
      : null,
    counts.triggers > 0 ? plural(counts.triggers, "trigger", "triggers") : null,
    counts.runners > 0 ? plural(counts.runners, "runner", "runners") : null,
    counts.memberships > 0 ? plural(counts.memberships, "membership", "memberships") : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Sign-in only" : `Sign-in, ${parts.join(", ")}`;
}

/** The result's heading: how many were suspended, and whether any finished only part way. */
export function suspendResultTitle({ outcomes }: AccountSuspensionBatchResult): string {
  const suspended = outcomes.filter((outcome) => outcome.outcome === "suspended");
  const partWay = suspended.some((outcome) => outcome.result.suspension.failedSteps.length > 0);
  const one = outcomes.length === 1;
  if (suspended.length === 0) return one ? "Account not suspended" : "No accounts suspended";
  if (suspended.length < outcomes.length) {
    const count = `${suspended.length} of ${outcomes.length} accounts suspended`;
    return partWay ? `${count}, some part way` : count;
  }
  if (partWay) return one ? "Account suspended part way" : "Accounts suspended, some part way";
  return one ? "Account suspended" : "Accounts suspended";
}

/** Why a row needs attention: a run that failed for good, or one the sweep is still finishing. */
export function attentionLine(
  suspension: Pick<AccountSuspensionView, "status" | "failedSteps" | "retries">,
): string | null {
  if (suspension.failedSteps.length === 0) return null;
  const steps = suspension.failedSteps.map((step) => STEP_LABEL[step]).join(", ");
  if (suspension.status === "failed") {
    return `Failed after ${plural(suspension.retries, "retry", "retries")}: ${steps}. Suspend again once the cause is fixed.`;
  }
  return `Not finished: ${steps}. Retried automatically (${plural(suspension.retries, "retry", "retries")} so far).`;
}

export const STAYS_OFF_LABEL: Readonly<
  Record<(typeof ACCOUNT_SUSPENSION_STAYS_OFF)[number], string>
> = {
  api_keys: "API keys",
  legacy_project_keys: "legacy project keys",
  virtual_keys: "gateway keys",
  browser_sessions: "browser sessions",
  cli_logins: "CLI logins",
  triggers: "triggers",
};

/** The ids typed into the suspend dialog: split on lines, spaces or commas, each once. */
export function userIdsIn(typed: string): string[] {
  return [
    ...new Set(
      typed
        .split(/[\s,;]+/)
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
}
