/** The words the operator reads for a suspension: its status, who ran it and what it changed. */

import type {
  ACCOUNT_SUSPENSION_STAYS_OFF,
  AccountSuspensionBatchResult,
  AccountSuspensionCounts,
  AccountSuspensionStatus,
  AccountSuspensionStep,
  AccountSuspensionView,
  PaidSeatOrganization,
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

/** Which agent ran it and who approved it, the operator who ran it here, or the screening. */
export function actorLine({ actor }: Pick<AccountSuspensionView, "actor">): string {
  if (actor.kind === "screening") return "The sign-up screening, which refused a company name";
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

/** Where one person ended up: only an `active` row finished, and a lift may have taken it back. */
export type SuspendOutcomeStanding = "refused" | "finished" | "part_way" | "lifted";

export function standingOf(
  outcome: AccountSuspensionBatchResult["outcomes"][number],
): SuspendOutcomeStanding {
  if (outcome.outcome === "refused") return "refused";
  const { status } = outcome.result.suspension;
  if (status === "active") return "finished";
  if (status === "lifted" || status === "lifting") return "lifted";
  return "part_way";
}

/** The result's heading: how many are suspended now, and which finished part way or were lifted. */
export function suspendResultTitle({ outcomes }: AccountSuspensionBatchResult): string {
  const standings = outcomes.map(standingOf);
  const count = (standing: SuspendOutcomeStanding) =>
    standings.filter((each) => each === standing).length;
  const suspended = count("finished") + count("part_way");
  if (outcomes.length === 1) {
    return {
      refused: "Account not suspended",
      finished: "Account suspended",
      part_way: "Account suspended part way",
      lifted: "Suspension lifted before it finished",
    }[standings[0] ?? "refused"];
  }
  if (suspended === 0) return "No accounts suspended";
  const notes = [
    count("part_way") > 0 ? "some part way" : null,
    count("lifted") > 0 ? "some lifted before finishing" : null,
  ].filter((note): note is string => note !== null);
  const head =
    suspended < outcomes.length
      ? `${suspended} of ${outcomes.length} accounts suspended`
      : "Accounts suspended";
  return [head, ...notes].join(", ");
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

/** The suspend dialog's warning that the person holds a paid seat: it warns, never blocks. */
export function paidSeatWarning({
  organizations,
}: {
  organizations: readonly Pick<PaidSeatOrganization, "organizationName">[];
}): { title: string; body: string } {
  const names = new Intl.ListFormat("en-GB", { type: "conjunction" }).format(
    organizations.map((org) => org.organizationName),
  );
  return {
    title: "Holds a paid seat",
    body: `This person holds a paid seat in ${names}. They may be a paying customer. You can still suspend them.`,
  };
}
