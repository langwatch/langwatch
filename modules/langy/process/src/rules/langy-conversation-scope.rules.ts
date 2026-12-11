import {
  LANGY_CONVERSATION_ACCESS,
  LANGY_CONVERSATION_SCOPE_TYPE,
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationAccess,
  type LangyConversationScopeType,
  type LangyConversationVisibility,
} from "@langwatch/langy-contract";
import {
  AggregateProjectIsReadOnlyError,
  isAggregateProjectKind,
  PROJECT_KIND,
} from "@langwatch/project-contract";

/**
 * What a conversation's scope is read from: the project's kind, and whether it is a person's
 * own.
 */
export type LangyScopeProject = { kind: string; isPersonal: boolean };

/** What a new conversation records about where it belongs (ADR-232, decisions 2 and 3). */
export type LangyNewConversationScope = {
  scopeType: LangyConversationScopeType;
  visibility: LangyConversationVisibility;
};

/**
 * The scope type of a conversation in this project. An aggregate is read only and gets no team
 * Langy (ADR-177). No project kind marks a gateway project yet, so none derives to it.
 */
export function langyConversationScopeTypeOf(
  project: LangyScopeProject,
): LangyConversationScopeType {
  if (isAggregateProjectKind(project.kind)) throw new AggregateProjectIsReadOnlyError();
  if (project.isPersonal) return LANGY_CONVERSATION_SCOPE_TYPE.PERSONAL_PROJECT;
  if (project.kind === PROJECT_KIND.INTERNAL_GOVERNANCE) {
    return LANGY_CONVERSATION_SCOPE_TYPE.GOVERNANCE_PROJECT;
  }
  return LANGY_CONVERSATION_SCOPE_TYPE.LLM_OPS_PROJECT;
}

/** A personal project, where coding agents live, holds private conversations only. */
export function holdsTeamConversations(scopeType: LangyConversationScopeType): boolean {
  return scopeType !== LANGY_CONVERSATION_SCOPE_TYPE.PERSONAL_PROJECT;
}

/**
 * Undefined while team Langy is off: nothing new is recorded and the turn folds to private.
 * Team only for a team member who asks in a scope that holds team conversations (ADR-232).
 */
export function deriveLangyConversationScope({
  project,
  requested,
  teamReleased,
  isTeamMember,
}: {
  project: LangyScopeProject;
  requested: LangyConversationVisibility | undefined;
  teamReleased: boolean;
  isTeamMember: boolean;
}): LangyNewConversationScope | undefined {
  if (!teamReleased) return undefined;
  const scopeType = langyConversationScopeTypeOf(project);
  const isTeam =
    requested === LANGY_CONVERSATION_VISIBILITY.TEAM &&
    holdsTeamConversations(scopeType) &&
    isTeamMember;
  return {
    scopeType,
    visibility: isTeam ? LANGY_CONVERSATION_VISIBILITY.TEAM : LANGY_CONVERSATION_VISIBILITY.PRIVATE,
  };
}

/** A stored visibility as reads use it: anything but `team`, a missing one included, is private. */
export function langyConversationVisibilityOf(stored: string | null): LangyConversationVisibility {
  return stored === LANGY_CONVERSATION_VISIBILITY.TEAM
    ? LANGY_CONVERSATION_VISIBILITY.TEAM
    : LANGY_CONVERSATION_VISIBILITY.PRIVATE;
}

/**
 * Who holds a conversation, asked by one reader. A team one says so, since only its team may write
 * in it (ADR-232). Archived is its own answer, not missing: id adoption must refuse an archived
 * collision rather than append to a closed aggregate, while a stale id may mint a fresh one.
 */
export type LangyConversationOwnership =
  | "owned"
  | "other"
  | "owned_team"
  | "other_team"
  | "archived"
  | "missing";

/** The ownership answer for a stored conversation row, or for none (`missing`). */
export function langyConversationOwnershipOf({
  row,
  userId,
}: {
  row: { ownerUserId: string; archived: boolean; visibility: string | null } | null;
  userId: string;
}): LangyConversationOwnership {
  if (!row) return "missing";
  if (row.archived) return "archived";
  const visibility = langyConversationVisibilityOf(row.visibility);
  const isTeam = visibility === LANGY_CONVERSATION_VISIBILITY.TEAM;
  if (row.ownerUserId === userId) return isTeam ? "owned_team" : "owned";
  return isTeam ? "other_team" : "other";
}

/**
 * Whether the reader may open a conversation they can see: a team conversation is closed to
 * anyone the live membership answer leaves off the team (ADR-232, decision 7).
 */
export function langyConversationAccessOf({
  visibility,
  isTeamMember,
}: {
  visibility: LangyConversationVisibility;
  isTeamMember: boolean;
}): LangyConversationAccess {
  return visibility === LANGY_CONVERSATION_VISIBILITY.TEAM && !isTeamMember
    ? LANGY_CONVERSATION_ACCESS.CLOSED
    : LANGY_CONVERSATION_ACCESS.OPEN;
}
