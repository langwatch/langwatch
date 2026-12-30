/** Pieces both ledger reads share: the tenant list and the read deadline. */

/** A read gives up after this many seconds, so a heavy organization fails instead of hanging. */
export const METERED_READ_MAX_EXECUTION_SECONDS = 20;

/** The `TenantId IN (...)` list and its params: the guard wants one bound String per tenant. */
export function tenantSet({ tenantIds }: { tenantIds: readonly string[] }): {
  placeholders: string;
  params: Record<string, string>;
} {
  return {
    placeholders: tenantIds.map((_, index) => `{tenant${index}:String}`).join(", "),
    params: Object.fromEntries(tenantIds.map((id, index) => [`tenant${index}`, id])),
  };
}
