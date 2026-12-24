// What a multi-organization CLI login reaches, in the approval page's words.
// Spec: specs/ai-gateway/governance/cli-login-organizations.feature.

import type { ApiKeyOrganization, CliLoginReach } from "./api-key-host.ts";
import { resolveCliAuthProjects } from "./cli-auth-projects.ts";

export type ReachProject = { id: string; name: string; slug: string };

export type ReachOrganization = {
  id: string;
  name: string;
  slug: string;
  role: string | null;
  /** False where AI governance is off: the server leaves it out of the login. */
  governed: boolean;
  projects: ReachProject[];
};

/**
 * Every organization the reader can pick, each with the projects a login may be narrowed to:
 * shared projects and the reader's own personal one, never another person's or an aggregate.
 */
export function reachOrganizationsFrom({
  organizations,
  currentUserId,
}: {
  organizations: ApiKeyOrganization[];
  currentUserId: string | null;
}): ReachOrganization[] {
  return organizations.map((organization) => {
    const { projects, personalProject } = resolveCliAuthProjects({
      teams: organization.teams,
      currentUserId,
    });
    const offered = [...projects, ...(personalProject ? [personalProject] : [])];
    return {
      id: organization.id,
      name: organization.name,
      slug: organization.slug ?? organization.id,
      role: organization.role ?? null,
      governed: organization.governanceEnabled !== false,
      projects: offered.map(({ id, name, slug }) => ({ id, name, slug })),
    };
  });
}

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Admin",
  MEMBER: "Member",
  EXTERNAL: "Lite Member",
  DEVELOPER: "Developer",
};

/** The seat role as the product names it, or null when unknown. */
export function roleLabel(role: string | null): string | null {
  if (!role) return null;
  return ROLE_LABELS[role] ?? null;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The organizations a login may reach: those with AI governance on. */
export function governedOrganizations(organizations: ReachOrganization[]): ReachOrganization[] {
  return organizations.filter((organization) => organization.governed);
}

function plural({ count, one, many }: { count: number; one: string; many: string }): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The picked projects, each with the organization it belongs to, in tree order. */
function pickedProjects({
  projectIds,
  organizations,
}: {
  projectIds: string[];
  organizations: ReachOrganization[];
}): { organization: ReachOrganization; project: ReachProject }[] {
  const picked = new Set(projectIds);
  return organizations.flatMap((organization) =>
    organization.projects
      .filter((project) => picked.has(project.id))
      .map((project) => ({ organization, project })),
  );
}

/** What the login reaches, one name each: organization names, or "Org / project-slug". */
export function reachedNames({
  reach,
  organizations,
}: {
  reach: CliLoginReach;
  organizations: ReachOrganization[];
}): string[] {
  if (reach.kind === "all") {
    return governedOrganizations(organizations).map((organization) => organization.name);
  }
  if (reach.kind === "organizations") {
    const picked = new Set(reach.organizationIds);
    return organizations.filter((o) => picked.has(o.id)).map((o) => o.name);
  }
  return pickedProjects({ projectIds: reach.projectIds, organizations }).map(
    ({ organization, project }) => `${organization.name} / ${project.slug}`,
  );
}

export type ReachSummary = { title: string; detail: string; chips: string[] };

/** The Reaches row of the approval card. */
export function reachSummary({
  reach,
  organizations,
}: {
  reach: CliLoginReach;
  organizations: ReachOrganization[];
}): ReachSummary {
  const names = reachedNames({ reach, organizations });
  if (reach.kind === "all") {
    const skipped = organizations.filter((organization) => !organization.governed);
    const skippedLine =
      skipped.length > 0
        ? ` Leaves out ${joinNames(skipped.map((organization) => organization.name))}, where AI governance is off.`
        : "";
    return {
      title: "All your organizations",
      detail: `${names.length} today, and any you join later. Your role in each one decides what it can do.${skippedLine}`,
      chips: names,
    };
  }
  const closing = "Nothing else, even after you join more.";
  if (reach.kind === "organizations") {
    return {
      title: plural({ count: names.length, one: "organization", many: "organizations" }),
      detail: `${joinNames(names)}. ${closing}`,
      chips: [],
    };
  }
  const projects = pickedProjects({ projectIds: reach.projectIds, organizations });
  const organizationCount = new Set(projects.map(({ organization }) => organization.id)).size;
  return {
    title: `${plural({ count: projects.length, one: "project", many: "projects" })} in ${plural({ count: organizationCount, one: "organization", many: "organizations" })}`,
    detail: `${joinNames(names)}. ${closing}`,
    chips: [],
  };
}

/** A narrowed reach must name at least one organization or project. */
export function isReachComplete(reach: CliLoginReach): boolean {
  if (reach.kind === "organizations") return reach.organizationIds.length > 0;
  if (reach.kind === "projects") return reach.projectIds.length > 0;
  return true;
}

/**
 * The login's home organization: the one the page is in when the login reaches it, else the
 * first organization it reaches.
 */
export function homeOrganizationFor({
  reach,
  organizations,
  preferredOrganizationId,
}: {
  reach: CliLoginReach;
  organizations: ReachOrganization[];
  preferredOrganizationId: string | null;
}): string | null {
  const reached = organizationsReached({ reach, organizations });
  if (preferredOrganizationId && reached.includes(preferredOrganizationId)) {
    return preferredOrganizationId;
  }
  return reached[0] ?? null;
}

function organizationsReached({
  reach,
  organizations,
}: {
  reach: CliLoginReach;
  organizations: ReachOrganization[];
}): string[] {
  if (reach.kind === "all") {
    return governedOrganizations(organizations).map((organization) => organization.id);
  }
  if (reach.kind === "organizations") {
    return reach.organizationIds.filter((id) => organizations.some((each) => each.id === id));
  }
  return [
    ...new Set(
      pickedProjects({ projectIds: reach.projectIds, organizations }).map(
        ({ organization }) => organization.id,
      ),
    ),
  ];
}

export type CheckState = "on" | "partial" | "off";

/** An organization's box in the project tree: ticked, partly ticked, or empty. */
export function organizationCheckState({
  organization,
  projectIds,
}: {
  organization: ReachOrganization;
  projectIds: string[];
}): CheckState {
  const picked = organization.projects.filter((project) => projectIds.includes(project.id)).length;
  if (picked === 0) return "off";
  return picked === organization.projects.length ? "on" : "partial";
}

/** Ticking an organization's box picks all its projects; unticking a full one drops them. */
export function toggleOrganizationProjects({
  organization,
  projectIds,
}: {
  organization: ReachOrganization;
  projectIds: string[];
}): string[] {
  const own = new Set(organization.projects.map((project) => project.id));
  const others = projectIds.filter((id) => !own.has(id));
  if (organizationCheckState({ organization, projectIds }) === "on") return others;
  return [...others, ...organization.projects.map((project) => project.id)];
}

/** Adds the id when absent, removes it when present. */
export function toggleId({ ids, id }: { ids: string[]; id: string }): string[] {
  return ids.includes(id) ? ids.filter((existing) => existing !== id) : [...ids, id];
}
