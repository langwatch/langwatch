import {
  LWQL_ALL_PROJECTS,
  type LangWatchQLCaller,
  type LangWatchQLMemberWindow,
} from "@langwatch/analytics-contract";
import type { OrganizationRole } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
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

/**
 * The projects a person may read, of those given: another member's personal project only as an
 * organization admin, by role or by any grant of `organization:manage` on the organization.
 * Authz is asked at most once, only when such a project is present; its outage propagates.
 * @see modules/dashboard/adrs/002-organization-wide-dashboards-area.md (decision 9)
 */
export async function selectReadableByPerson<
  Candidate extends Pick<ProjectIdentity, "isPersonal" | "ownerUserId">,
>({
  authz,
  projects,
  userId,
  organizationId,
  organizationRole,
}: {
  authz: Pick<AuthzApi, "checkByIds">;
  projects: readonly Candidate[];
  userId: string;
  organizationId: string;
  /** The person's role when a decision already carried it; the check below answers it too. */
  organizationRole?: OrganizationRole | null;
}): Promise<readonly Candidate[]> {
  const ownOrShared = projects.filter(
    ({ isPersonal, ownerUserId }) => !isPersonal || ownerUserId === userId,
  );
  if (ownOrShared.length === projects.length || organizationRole === "ADMIN") return projects;
  const asked = await authz.checkByIds({
    principal: { type: "user", id: userId },
    permission: "organization:manage",
    organizationId,
  });

  return asked.allowed || asked.organizationRole === "ADMIN" ? projects : ownOrShared;
}

/** Every project a key or member reads, in id order so the echoed list is stable. */
export function inStableOrder<Project extends { id: string }>(
  projects: readonly Project[],
): Project[] {
  return projects.toSorted((a, b) => Number(a.id > b.id) - Number(a.id < b.id));
}
