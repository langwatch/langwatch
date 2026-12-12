import type { Actor } from "@langwatch/authorization";
import type { DashboardViewer } from "@langwatch/dashboard-contract";

/** The key a door resolved, as the board rules read it: no id for a token or a legacy key. */
type DoorKey = Readonly<{ apiKeyId: string | null }>;

/**
 * Who a board REST call authors a board as: the person behind the actor, as for `viewerOfActor`,
 * else the key itself when it names nobody, so only that key (and the owner) reach the board.
 */
export function authorOfCaller({ actor, key }: { actor: Actor | null; key: DoorKey }): {
  createdById?: string;
  createdByApiKeyId?: string;
} {
  if (actor?.type === "user") return { createdById: actor.id };
  return key.apiKeyId ? { createdByApiKeyId: key.apiKeyId } : {};
}

/**
 * Who a board REST call reads as: the person behind the actor, else a key that names nobody by
 * its id, which reaches only the Only me boards it made. A legacy project key names neither and
 * reads as before. Spec: modules/dashboard/specs/dashboards-organization-area.feature.
 */
export function readerOfCaller({ actor, key }: { actor: Actor | null; key: DoorKey }): {
  viewer?: DashboardViewer;
  apiKeyId?: string;
} {
  if (actor?.type === "user") return viewerOfActor({ actor });
  return key.apiKeyId ? { apiKeyId: key.apiKeyId } : {};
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
