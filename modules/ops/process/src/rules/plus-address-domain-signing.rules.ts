/**
 * What an operator's passkey signs for one allowlist change (ADR-221, decision 7), and how long
 * the signature stays good.
 */
import { createHash, randomBytes } from "node:crypto";

import {
  OpsImpersonatedOperatorRefusedError,
  OpsOperatorSessionRequiredError,
  type OpsPlusAddressDomainCaller,
  PLUS_ADDRESS_DOMAIN_DECISION_TTL_MS,
} from "@langwatch/ops-contract";
import type { PlusAddressChange } from "@langwatch/organization-contract";

/** The challenge: a hash over the change, the stored domains in order, the reason and the nonce. */
export function plusAddressDomainChallengeOf(fields: {
  change: PlusAddressChange;
  domains: readonly string[];
  reason: string | null;
  issuedAtMs: number;
  nonce: string;
  operatorUserId: string;
}): string {
  const canonical = {
    kind: "plus-address-domains",
    change: fields.change,
    domains: fields.domains.toSorted(byCodeUnits),
    reason: fields.reason,
    issuedAtMs: fields.issuedAtMs,
    nonce: fields.nonce,
    operatorUserId: fields.operatorUserId,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
}

function byCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** A fresh one-use nonce, which organization claims once when the change runs. */
export function drawPlusAddressDomainNonce(): string {
  return randomBytes(24).toString("base64url");
}

export function isPlusAddressDomainDecisionFresh({
  issuedAtMs,
  nowMs,
}: {
  issuedAtMs: number;
  nowMs: number;
}): boolean {
  const age = nowMs - issuedAtMs;
  return age >= 0 && age <= PLUS_ADDRESS_DOMAIN_DECISION_TTL_MS;
}

/**
 * The operator a change is signed by: the door admits a platform operator's own session, and a
 * session that is no user's or is impersonated is refused here too (a 403, never a 500).
 * @throws {OpsOperatorSessionRequiredError} for a session that is not a signed-in user's
 * @throws {OpsImpersonatedOperatorRefusedError} for an impersonated session
 */
export function ownOperatorOf({ actor }: OpsPlusAddressDomainCaller): string {
  if (actor.type !== "user" || !actor.id) throw new OpsOperatorSessionRequiredError();
  if (actor.impersonatorId) throw new OpsImpersonatedOperatorRefusedError();
  return actor.id;
}
