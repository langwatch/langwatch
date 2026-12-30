import { createHash } from "node:crypto";

import {
  ACCOUNT_SUSPENSION_DECISION_TTL_MS,
  ACCOUNT_SUSPENSION_MAX_RETRIES,
  type AccountSuspensionActor,
  type AccountSuspensionCounts,
  type AccountSuspensionRefusal,
  type AccountSuspensionStatus,
  type AccountSuspensionStep,
  type AccountSuspensionView,
} from "@langwatch/account-suspension-contract";
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";

import type { AccountSuspensionRow } from "../repositories/account-suspension.repository.ts";

export const ZERO_COUNTS: AccountSuspensionCounts = {
  accountRetired: false,
  memberships: 0,
  apiKeys: 0,
  legacyProjectKeys: 0,
  virtualKeys: 0,
  attributedVirtualKeys: 0,
  triggers: 0,
  runners: 0,
  runnersConfigured: false,
};

/** The reason a suspension the sign-up screening asked for records (ADR-223). */
export const SIGN_UP_SCREENING_SUSPENSION_REASON = "The sign-up screening refused a company name";

/** Who the owners record a run under: the operator, or the system's sign-up screening. */
export function ledgerActorOf(actor: AccountSuspensionActor): {
  type: "user" | "system";
  id: string;
} {
  if (actor.kind === "screening") return { type: "system", id: SYSTEM_ACTORS.signUpScreening };
  return { type: "user", id: actor.operatorUserId };
}

/** The sign-up screening's suspension: its run stops at a step that finds a shared organization. */
export function soleOnly({ row }: { row: Pick<AccountSuspensionRow, "actor"> }): boolean {
  return row.actor.kind === "screening";
}

/** A screening's run stops once its person shares an organization; unread, the rest failed. */
export function screeningStops({
  row,
  standing,
  failedSteps,
  rest,
}: {
  row: Pick<AccountSuspensionRow, "actor">;
  standing: Readonly<{ unknown: boolean; shared: readonly unknown[] }>;
  failedSteps: AccountSuspensionStep[];
  rest: readonly AccountSuspensionStep[];
}): boolean {
  if (!soleOnly({ row })) return false;
  if (standing.unknown) failedSteps.push(...rest);
  return standing.unknown || standing.shared.length > 0;
}

/** The shared organizations a last read sees, and those found shared earlier it no longer sees. */
export function keptShared<T extends { organizationId: string }>({
  after,
  earlier,
}: {
  after: readonly T[];
  earlier: readonly T[];
}): T[] {
  const seen = new Set(after.map((org) => org.organizationId));
  return [...after, ...earlier.filter((org) => !seen.has(org.organizationId))];
}

/** The newest suspension id stands for "none" when the person was never suspended. */
export const NO_SUSPENSION_BASIS = "none";

/** A person's basis: their newest suspension and whether it was lifted, or none. */
export function suspensionBasisOf(row: AccountSuspensionRow | undefined): string {
  if (!row) return NO_SUSPENSION_BASIS;
  return `${row.id}:${row.liftedAt === null ? "open" : "lifted"}`;
}

/**
 * What an operator's passkey signs in Ops (ADR-209, decisions 6 and 12): the sorted people, each
 * with their basis and a lift still under way, so a first run or a lift changes it (a rerun does
 * not) and the order does not.
 */
export function decisionChallengeOf(fields: {
  action: "suspend" | "unsuspend";
  bases: readonly { userId: string; basis: string; liftUnfinished?: boolean }[];
  reason: string;
  operatorUserId: string;
  issuedAtMs: number;
}): string {
  const people = fields.bases
    .toSorted((a, b) => byCodeUnits(a.userId, b.userId))
    .map(({ userId, basis, liftUnfinished }) =>
      liftUnfinished === true ? [userId, basis, "lift-unfinished"] : [userId, basis],
    );
  const canonical = {
    kind: "account-suspension",
    action: fields.action,
    issuedAtMs: fields.issuedAtMs,
    operatorUserId: fields.operatorUserId,
    people,
    reason: fields.reason,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
}

/** Orders ids by code unit, the same on every machine and locale. */
function byCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Where a run leaves an open suspension: done, still to finish, or out of retries. */
export function statusAfterRun({
  failedSteps,
  retries,
}: {
  failedSteps: readonly AccountSuspensionStep[];
  retries: number;
}): Extract<AccountSuspensionStatus, "active" | "suspending" | "failed"> {
  if (failedSteps.length === 0) return "active";
  return retries >= ACCOUNT_SUSPENSION_MAX_RETRIES ? "failed" : "suspending";
}

/** A signed decision is good for five minutes from the moment the server issued. */
export function isDecisionFresh({
  issuedAtMs,
  nowMs,
}: {
  issuedAtMs: number;
  nowMs: number;
}): boolean {
  const age = nowMs - issuedAtMs;
  return age >= 0 && age <= ACCOUNT_SUSPENSION_DECISION_TTL_MS;
}

export function sumCounts(
  a: AccountSuspensionCounts,
  b: AccountSuspensionCounts,
): AccountSuspensionCounts {
  return {
    accountRetired: a.accountRetired || b.accountRetired,
    memberships: a.memberships + b.memberships,
    apiKeys: a.apiKeys + b.apiKeys,
    legacyProjectKeys: a.legacyProjectKeys + b.legacyProjectKeys,
    virtualKeys: a.virtualKeys + b.virtualKeys,
    attributedVirtualKeys: a.attributedVirtualKeys + b.attributedVirtualKeys,
    triggers: a.triggers + b.triggers,
    runners: a.runners + b.runners,
    runnersConfigured: a.runnersConfigured || b.runnersConfigured,
  };
}

export function viewOf({
  row,
  userEmail,
}: {
  row: AccountSuspensionRow;
  userEmail: string | null;
}): AccountSuspensionView {
  return {
    id: row.id,
    userId: row.userId,
    userEmail,
    status: row.status,
    reason: row.reason,
    actor: row.actor,
    failedSteps: [...row.failedSteps],
    retries: row.retries,
    counts: row.counts,
    needsHuman: [...row.needsHuman],
    suspendedAt: row.suspendedAt.toString(),
    lastRunAt: row.lastRunAt?.toString() ?? null,
    liftedAt: row.liftedAt?.toString() ?? null,
    liftedByUserId: row.liftedByUserId,
    liftReason: row.liftReason,
  };
}

/** The code a person's outcome carries when their run failed for a reason nobody named. */
export const UNEXPECTED_CODE = "account_suspension_failed";

/** A refusal is that person's outcome; anything unexpected is too, so the batch goes on. */
export function refusalOf({
  userId,
  error,
}: {
  userId: string;
  error: unknown;
}): AccountSuspensionRefusal {
  if (error instanceof HandledError) {
    return { userId, outcome: "refused", code: error.code, message: error.message };
  }
  return {
    userId,
    outcome: "refused",
    code: UNEXPECTED_CODE,
    message: "The suspension could not run for this account. It is logged; try again.",
  };
}
