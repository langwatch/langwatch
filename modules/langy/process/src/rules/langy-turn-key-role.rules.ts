import {
  LANGY_CONVERSATION_VISIBILITY,
  LANGY_WORKER_KEY_ROLE,
  type LangyConversationVisibility,
  type LangyWorkerKeyRole,
} from "@langwatch/langy-contract";

/**
 * The key a turn runs on (ADR-232 decision 8), decided once per turn: both the key minted and the
 * worker the turn may reuse follow it. The read-only ceiling wins over team, since the team key
 * can write, except for a team turn no person started: it has no person's key (decision 15).
 */
export function langyTurnKeyRoleOf({
  readOnly,
  visibility,
  isTeamActor = false,
}: {
  readOnly: boolean;
  visibility: LangyConversationVisibility;
  isTeamActor?: boolean;
}): LangyWorkerKeyRole {
  if (isTeamActor) return LANGY_WORKER_KEY_ROLE.TEAM;
  if (readOnly) return LANGY_WORKER_KEY_ROLE.READ_ONLY;
  return visibility === LANGY_CONVERSATION_VISIBILITY.TEAM
    ? LANGY_WORKER_KEY_ROLE.TEAM
    : LANGY_WORKER_KEY_ROLE.PERSON;
}
