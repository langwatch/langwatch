import type { RestKeyCredential } from "@langwatch/api/rest";
import type { Actor } from "@langwatch/authorization";
import type { DashboardViewer } from "@langwatch/dashboard-contract";

/** The key a door resolved, as the board rules read it: no id for a token or a legacy key. */
export type DoorKey = Pick<RestKeyCredential, "apiKeyId">;

/**
 * Who a board REST call authors a board as: the person behind the actor, as for `viewerOfActor`,
 * else the key itself when it names nobody, recorded as no author. At Only me only that key, and
 * the owner of the personal project it is in, reach the board. A legacy key names neither.
 */
export function authorOfCaller({ actor, key }: { actor: Actor | null; key: DoorKey }): {
  createdById?: string;
  createdByApiKeyId?: string;
} {
  if (actor?.type === "user") return { createdById: actor.id };
  return key.apiKeyId ? { createdByApiKeyId: key.apiKeyId } : {};
}

/** Who a board REST call reads as: the person a key names, or else the key by its id, if any. */
type BoardReader = { viewer?: DashboardViewer; apiKeyId?: string };

/**
 * Who a board REST call reads as: the person behind the actor, else a key that names nobody by
 * its id, which reaches only the Only me boards it made. A legacy project key names neither, so
 * it reaches no Only me board. Spec: modules/dashboard/specs/dashboards-organization-area.feature.
 */
export function readerOfCaller({ actor, key }: { actor: Actor | null; key: DoorKey }): BoardReader {
  const ownerUserId = actor?.type === "user" ? actor.id : null;
  return readerOfKey({ ownerUserId, apiKeyId: key.apiKeyId });
}

/**
 * The reader `readerOfCaller` names, from the key's owner and id as a delete confirmation is
 * handed them, so the card sees exactly what the delete would remove.
 */
export function readerOfKey({
  ownerUserId,
  apiKeyId,
}: {
  ownerUserId: string | null;
  apiKeyId: string | null;
}): BoardReader {
  if (ownerUserId) return { viewer: { userId: ownerUserId } };
  return apiKeyId ? { apiKeyId } : {};
}

/**
 * The person a REST call is made for, as the door's actor names them: the owner of a personal
 * API key, or the holder of an access token. A key that names nobody has no viewer, so the
 * scope rules read it as a project credential. Spec: dashboards-v2.feature AC196, AC197.
 */
export function viewerOfActor({ actor }: { actor: Actor | null }): { viewer?: DashboardViewer } {
  return actor?.type === "user" ? { viewer: { userId: actor.id } } : {};
}

/**
 * The person a delete confirmation reads its record's name for: the key's owner, the same person
 * `viewerOfActor` names for the handler, so the card sees exactly what the delete would remove.
 * A key that names nobody has no viewer. Spec: langy-delete-confirmation.feature.
 */
export function viewerOfOwner({ ownerUserId }: { ownerUserId: string | null }): {
  viewer?: DashboardViewer;
} {
  return ownerUserId ? { viewer: { userId: ownerUserId } } : {};
}
