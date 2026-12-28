/**
 * What an address naming the wrong project does: a page name or the `@project` placeholder opens
 * that page in the reader's project; a project they cannot open is refused, never swapped for
 * theirs. specs/navigation/project-address-redirect.feature
 */

import type { NavigationProject } from "@langwatch/navigation-contract";

/** The placeholder a mail or a doc link writes where the reader's project belongs. */
export const PROJECT_PLACEHOLDER = "@project";

export interface ProjectAddressInput {
  /** The raw `:project` segment, reserved words included. */
  projectParam: string | undefined;
  /** The same segment when it names a project; undefined for a reserved word. */
  projectSlugFromAddress: string | undefined;
  /** The project the workspace resolved the address to. */
  project: Pick<NavigationProject, "slug"> | undefined;
  isLoading: boolean;
  demoProjectSlug: string | undefined;
  pathname: string;
  search: string;
}

/** The address to replace this one with, or null to stay. */
export function projectAddressRedirect({
  projectParam,
  projectSlugFromAddress,
  project,
  isLoading,
  pathname,
  search,
}: ProjectAddressInput): string | null {
  if (isLoading || projectParam === void 0 || !project) return null;
  // `/analytics` names a page, not a project: it opens that page in the current project.
  if (projectSlugFromAddress === void 0) return `/${project.slug}/${projectParam}`;
  if (projectParam !== PROJECT_PLACEHOLDER) return null;
  return `/${project.slug}${projectRedirectSubPath({ pathname, oldProject: projectParam })}${search}`;
}

/**
 * The project an address names that this reader cannot open, or undefined. The graph holds only
 * what they can open, so a project that does not exist reads the same: the refusal says both.
 */
export function refusedProjectSlug({
  projectSlugFromAddress,
  project,
  isLoading,
  demoProjectSlug,
}: Pick<
  ProjectAddressInput,
  "projectSlugFromAddress" | "project" | "isLoading" | "demoProjectSlug"
>): string | undefined {
  if (isLoading || projectSlugFromAddress === void 0) return void 0;
  if (projectSlugFromAddress === PROJECT_PLACEHOLDER) return void 0;
  if (demoProjectSlug && projectSlugFromAddress === demoProjectSlug) return void 0;
  if (project?.slug === projectSlugFromAddress) return void 0;
  return projectSlugFromAddress;
}

/**
 * What follows the old project segment, so `/@project/traces` keeps `/traces`.
 * The router decodes the segment and the address keeps it encoded, so both match.
 */
export function projectRedirectSubPath({
  pathname,
  oldProject,
}: {
  pathname: string;
  oldProject: string;
}): string {
  const rest = (prefix: string): string | null => {
    if (!pathname.startsWith(prefix)) return null;
    const after = pathname.slice(prefix.length);
    return after === "" || after.startsWith("/") ? after : null;
  };
  return rest(`/${oldProject}`) ?? rest(`/${encodeURIComponent(oldProject)}`) ?? "";
}
