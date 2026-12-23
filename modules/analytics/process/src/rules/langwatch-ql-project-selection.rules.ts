import {
  LWQL_ALL_PROJECTS,
  type LangWatchQLCaller,
  type LangWatchQLMemberWindow,
} from "@langwatch/analytics-contract";
import type { AuthzApi, AuthzPrincipalRef } from "@langwatch/authz-contract";
import type { ProjectIdentity } from "@langwatch/project-contract";

/** The members an aggregate's statement runs over, and where each is read from. */
export type MemberScope = Readonly<{
  projects: readonly LangWatchQLCaller[];
  memberWindows: readonly LangWatchQLMemberWindow[];
}>;

/**
 * The projects a request names: `projects`, or the one `projectId`; none when it names none.
 * `conflict` is set when it names both, which no door accepts.
 */
export function selectNamedProjects({
  projectId,
  projects,
}: {
  projectId?: string | undefined;
  projects?: readonly string[] | "all" | undefined;
}): { named: readonly string[] | undefined; all: boolean; conflict: boolean; stray: boolean } {
  const all = projects === LWQL_ALL_PROJECTS;
  // The schema normalizes the word; any other string would be spread as a list of characters.
  const stray = typeof projects === "string" && !all;
  const list = all || stray ? undefined : projects;

  return {
    named: list ?? (projectId === undefined ? undefined : [projectId]),
    all,
    stray,
    conflict: projectId !== undefined && projects !== undefined,
  };
}

/**
 * An aggregate's members cut to the projects a card names. `complete` is false when a name is
 * not a member, which the caller answers with the one id-free refusal.
 */
export function narrowAggregate({
  aggregate,
  named,
}: {
  aggregate: MemberScope;
  named: readonly string[];
}): { scope: MemberScope; complete: boolean } {
  const wanted = new Set(named);
  const projects = aggregate.projects.filter((member) => wanted.has(member.id));

  return {
    complete: projects.length === wanted.size,
    scope: {
      projects,
      memberWindows: aggregate.memberWindows.filter((window) => wanted.has(window.projectId)),
    },
  };
}

type MaybePersonal = Pick<ProjectIdentity, "id" | "isPersonal" | "ownerUserId">;

/** Whether a project's own row names somebody else, or nobody, as its owner. */
const isAnothersPersonal = ({
  project: { isPersonal, ownerUserId },
  userId,
}: {
  project: MaybePersonal;
  userId: string | null;
}): boolean => isPersonal && (userId === null || ownerUserId !== userId);

/**
 * Other people's personal projects among these that a key looks inside (ADR-272), asked once for
 * all of them so a run writes one row, not one per project. Not a filter: a project left out here
 * may still be read by grant, which a check of `analytics:view` answers. An outage propagates.
 */
export async function findQueryablePersonal({
  authz,
  projects,
  principal,
  userId,
  organizationId,
}: {
  authz: Pick<AuthzApi, "findPersonalProjectLooks">;
  projects: readonly MaybePersonal[];
  principal: AuthzPrincipalRef;
  /** The key's user; null for a key with none. */
  userId: string | null;
  organizationId: string;
}): Promise<ReadonlySet<string>> {
  const others = projects.filter((project) => isAnothersPersonal({ project, userId }));
  if (others.length === 0) return new Set();
  return authz.findPersonalProjectLooks({
    principal,
    organizationId,
    projectIds: others.map(({ id }) => id),
    permission: "analytics:view",
  });
}

/** Every project a key or member reads, in id order so the echoed list is stable. */
export function inStableOrder<Project extends { id: string }>(
  projects: readonly Project[],
): Project[] {
  return projects.toSorted((a, b) => Number(a.id > b.id) - Number(a.id < b.id));
}
