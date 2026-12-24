import { parse } from "@langwatch/ksuid";
import { LANGY_HEALTH_CHECK_KEY_RESOURCE } from "@langwatch/langy-contract";

/** Who started a turn, as the turn-result counter labels it: two values, so the series stay few. */
export type LangyTurnSource = "health" | "person";

/**
 * A turn sent under a key the health canary minted is a health check. Any other key is a person's,
 * including a non-KSUID key, or `undefined` (no stored key, sent before admission existed).
 * `source` is for metrics only: callers choose their own key, so it must never decide access.
 */
export function langyTurnSourceOf(idempotencyKey: string | undefined): LangyTurnSource {
  return idempotencyKey !== undefined && isHealthCheckKey(idempotencyKey) ? "health" : "person";
}

function isHealthCheckKey(key: string): boolean {
  try {
    return parse(key).resource === LANGY_HEALTH_CHECK_KEY_RESOURCE;
  } catch {
    return false;
  }
}
