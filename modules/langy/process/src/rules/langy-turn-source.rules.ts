import { parse } from "@langwatch/ksuid";
import { LANGY_HEALTH_CHECK_KEY_RESOURCE } from "@langwatch/langy-contract";

/** Who started a turn, as the turn-result counter labels it: two values, so the series stay few. */
export type LangyTurnSource = "health" | "person";

/**
 * A turn sent under a key the health canary minted is a health check. Any other key, a key that is
 * no KSUID at all, or no stored key (sent before admission existed) is a person's. Callers choose
 * their own key, so `source` is for metrics only and must never decide access.
 */
export function langyTurnSourceOf(idempotencyKeys: readonly string[]): LangyTurnSource {
  return idempotencyKeys.some(isHealthCheckKey) ? "health" : "person";
}

function isHealthCheckKey(key: string): boolean {
  try {
    return parse(key).resource === LANGY_HEALTH_CHECK_KEY_RESOURCE;
  } catch {
    return false;
  }
}
