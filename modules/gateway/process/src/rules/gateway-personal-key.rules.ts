/**
 * Which keys are someone's own (gateway-budget-service.feature); analytics' views say it in SQL and
 * its spend datasets ask getHiddenUsage. A deleted key is personal only on a budget's detail. A key
 * with no owner, no mark and a gone creator is personal for spend; its budget only to analytics.
 */

import { isMachineActorId } from "./gateway-governance-actor.rules.ts";

/** Who a virtual key belongs to, as the personal-key rule reads it. */
export type VirtualKeyOwnership = Readonly<{
  principalUserId: string | null;
  mintedAsPersonal: boolean;
  createdById: string;
}>;

/** Personal on its own columns: it has a principal, or it was minted with one. */
export function isMarkedPersonal({
  principalUserId,
  mintedAsPersonal,
}: VirtualKeyOwnership): boolean {
  return principalUserId !== null || mintedAsPersonal;
}

/**
 * Unmarked and made by a person: such a key's ledger rows count as personal once its creator's
 * account is gone, which catches a key whose owner was erased before the mark existed. Its budget
 * stays shared. A machine (`svc_`, `system:`) never qualifies.
 */
export function hangsOnItsCreator(owner: VirtualKeyOwnership): boolean {
  return !isMarkedPersonal(owner) && !isMachineActorId(owner.createdById);
}

/** The only scopes a budget can be one person's through; an end-user cap through its anchor key. */
export const PERSONAL_SCOPE_TYPES: readonly ["PRINCIPAL", "VIRTUAL_KEY", "ATTRIBUTED_USER"] = [
  "PRINCIPAL",
  "VIRTUAL_KEY",
  "ATTRIBUTED_USER",
];

/** Whether a budget on `scopeType` could be one person's. */
export function isPersonalScopeType(scopeType: string): boolean {
  return (PERSONAL_SCOPE_TYPES as readonly string[]).includes(scopeType);
}

/**
 * Whether a budget's scope id may name a key: the key's own budget, or one capping each end user
 * anchored on it (a project anchor names no key, so it reads as none).
 */
export function scopeNamesKey({ scopeType }: { scopeType: string }): boolean {
  return scopeType === "VIRTUAL_KEY" || scopeType === "ATTRIBUTED_USER";
}
