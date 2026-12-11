/**
 * Which virtual keys are someone's own (gateway-budget-service.feature); analytics' visibility
 * overrides state it in SQL. A missing key row reads as shared there (its Postgres ledger rows go
 * with it) but personal here, since the detail screen's ClickHouse rows outlive it.
 */

/** Who a virtual key belongs to, as the personal-key rule reads it. */
export type VirtualKeyOwnership = Readonly<{
  principalUserId: string | null;
  mintedAsPersonal: boolean;
  createdById: string;
}>;

/** The creator a project credential or a user-less API key writes: `svc_<projectId>`. */
const MACHINE_CREATOR_PREFIX = "svc_";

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
 * stays shared. A machine never qualifies.
 */
export function hangsOnItsCreator(owner: VirtualKeyOwnership): boolean {
  return !isMarkedPersonal(owner) && !owner.createdById.startsWith(MACHINE_CREATOR_PREFIX);
}

/**
 * Whether a budget's scope id may name a key: the key's own budget, or one capping each end user
 * anchored on it (a project anchor names no key, so it reads as none).
 */
export function scopeNamesKey({ scopeType }: { scopeType: string }): boolean {
  return scopeType === "VIRTUAL_KEY" || scopeType === "ATTRIBUTED_USER";
}
