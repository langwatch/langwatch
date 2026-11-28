import { createHash } from "node:crypto";

import {
  ACCOUNT_SUSPENSION_DECISION_TTL_MS,
  type AccountSuspensionCounts,
  type AccountSuspensionView,
} from "@langwatch/account-suspension-contract";

import type { AccountSuspensionRow } from "../repositories/account-suspension.repository.ts";

export const ZERO_COUNTS: AccountSuspensionCounts = {
  accountRetired: false,
  memberships: 0,
  apiKeys: 0,
  virtualKeys: 0,
  triggers: 0,
  runners: 0,
  runnersConfigured: false,
};

/** The newest suspension id stands for "none" when the person was never suspended. */
export const NO_SUSPENSION_BASIS = "none";

/**
 * What an operator's passkey signs in Ops (ADR-209, decision 6). The basis is the person's newest
 * suspension id, lifted or not: once the decision runs it changes, so a signature applies once.
 */
export function decisionChallengeOf(fields: {
  action: "suspend" | "unsuspend";
  userId: string;
  reason: string;
  operatorUserId: string;
  basis: string;
  issuedAtMs: number;
}): string {
  const canonical = {
    kind: "account-suspension",
    action: fields.action,
    basis: fields.basis,
    issuedAtMs: fields.issuedAtMs,
    operatorUserId: fields.operatorUserId,
    reason: fields.reason,
    userId: fields.userId,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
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
    virtualKeys: a.virtualKeys + b.virtualKeys,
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
    counts: row.counts,
    needsHuman: [...row.needsHuman],
    suspendedAt: row.suspendedAt.toString(),
    liftedAt: row.liftedAt?.toString() ?? null,
    liftedByUserId: row.liftedByUserId,
    liftReason: row.liftReason,
  };
}
