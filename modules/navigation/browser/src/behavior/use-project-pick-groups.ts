/** Projects switcher offers; one answer for both; "New Project" for project:create access */

import type { ProjectPickerGroup } from "@langwatch/design-system/project-picker";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";

import { useNavigationHost } from "../model/navigation-host.ts";
import type { OpenBoard } from "../model/open-board.ts";
import { isListedInSwitcher } from "../model/personal-team.ts";
import { isOrganizationDashboardsPath } from "../model/products.ts";
import { useHasOrganizationLibrary } from "./use-product-home.ts";

/**
 * A From LangWatch board: its id names a catalogue template, which every project has. Read off the
 * address, as the route pattern is rebuilt from values and a project's slug may equal the id.
 */
const CURATED_BOARD_PATH = /^\/[^/]+\/dashboards\/curated\/[^/]+$/;

/** Project pick destination: swap project segment, drop trailing dynamic segments */
export function projectSwitchHref({
  pathname,
  routePattern,
  currentSlug,
  nextSlug,
}: {
  pathname: string;
  routePattern?: string | undefined;
  currentSlug: string | undefined;
  nextSlug: string;
}): string {
  if (!currentSlug) return `/${nextSlug}`;
  const prefix = `/${currentSlug}`;
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return `/${nextSlug}`;
  const kept = dropExtraDynamicSegment({ pathname, routePattern });
  return `/${nextSlug}${kept.slice(prefix.length)}`;
}

/** Drops first dynamic segment past :project per routePattern, unless it means the same anywhere */
function dropExtraDynamicSegment({
  pathname,
  routePattern,
}: {
  pathname: string;
  routePattern: string | undefined;
}): string {
  if (!routePattern || CURATED_BOARD_PATH.test(pathname)) return pathname;
  const patternSegments = routePattern.split("/");
  const pathSegments = pathname.split("/");
  if (patternSegments.length !== pathSegments.length) return pathname;

  const extraDynamicIndex = patternSegments.findIndex(
    (segment, index) => index > 1 && segment.startsWith(":"),
  );
  if (extraDynamicIndex === -1) return pathname;

  return pathSegments.slice(0, extraDynamicIndex).join("/") || "/";
}

/**
 * A pick's destination with a board open (ADR-002, D2): a Project-shared board reads its own
 * project, so the pick opens the next project's LLM Ops home; any other board stays open, at a
 * project's address in the next project, at the organization's with the next project in view.
 */
export function projectPickHref({
  pathname,
  routePattern,
  currentSlug,
  nextSlug,
  openBoard,
}: {
  pathname: string;
  routePattern?: string | undefined;
  currentSlug: string | undefined;
  nextSlug: string;
  openBoard: OpenBoard | null;
}): string {
  if (!openBoard) return projectSwitchHref({ pathname, routePattern, currentSlug, nextSlug });
  if (openBoard.isProjectShared || isOrganizationDashboardsPath(pathname)) return `/${nextSlug}`;
  return projectSwitchHref({ pathname, currentSlug, nextSlug });
}

/**
 * At an organization-level board that reads the project in view, a pick changes that project and
 * keeps the board open; undefined everywhere else, where a pick navigates to its address.
 */
export function useProjectInViewPick({
  openBoard,
}: {
  openBoard: OpenBoard | null;
}): ((href: string) => void) | undefined {
  const host = useNavigationHost();
  const keepsBoard =
    openBoard !== null &&
    !openBoard.isProjectShared &&
    isOrganizationDashboardsPath(host.pathname());
  if (!keepsBoard) return void 0;
  return (href) => {
    const team = host
      .openableTeams()
      .find((candidate) => candidate.projects.some(({ slug }) => `/${slug}` === href));
    const project = team?.projects.find(({ slug }) => `/${slug}` === href);
    if (!team || !project) return;
    host.rememberScope({ teamId: team.id, projectSlug: project.slug });
  };
}

/**
 * Teams reader may open with projects, their own personal one included. Once the organization's
 * Dashboards is known to be on, that one is found in Coding agents instead, and is listed here
 * only where that product is off and the picker is the one way left to reach it.
 */
export function useProjectPickGroups({
  openBoard = null,
}: { openBoard?: OpenBoard | null } = {}): ProjectPickerGroup[] {
  const host = useNavigationHost();
  const organization = host.organization();
  const project = host.project();
  const pathname = host.pathname();
  const routePattern = host.routePattern();
  const userId = host.currentUser()?.id;

  const isDashboardsOn = useHasOrganizationLibrary();
  const codingAgents = host.featureFlag(FrontendFlags.release_ui_ai_governance_enabled);
  const isCodingAgentsOff = !codingAgents.isLoading && !codingAgents.enabled;
  const listsPersonalProject = !isDashboardsOn || isCodingAgentsOff;

  const canCreateProject = host.hasPermission("project:create");

  if (!organization) return [];
  return host
    .openableTeams()
    .filter((team) => isListedInSwitcher(team, userId))
    .filter((team) => !team.isPersonal || listsPersonalProject)
    .filter((team) => team.projects.length > 0 || canCreateProject)
    .map((team) => ({
      team: {
        teamId: team.id,
        orgId: organization.id,
        label: team.name,
        // A personal workspace holds its owner's one project; main offered no create there.
        canCreateProject: canCreateProject && !team.isPersonal,
      },
      projects: team.projects.map((candidate) => ({
        projectId: candidate.id,
        label: candidate.name,
        isAggregate: isAggregateProjectKind(candidate.kind),
        href: projectPickHref({
          pathname,
          routePattern,
          currentSlug: project?.slug,
          nextSlug: candidate.slug,
          openBoard,
        }),
      })),
    }));
}
