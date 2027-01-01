import { useRouter } from "@langwatch/browser-host/use-router";
import { toEpochMs, type TimeInput } from "@langwatch/time";
import { useMemo } from "react";

export interface MinimalProject {
  id: string;
  slug: string;
  name: string;
  createdAt?: TimeInput | null;
}

export interface MinimalTeam {
  id: string;
  projects?: readonly MinimalProject[];
}

export interface MinimalOrganization {
  id: string;
  teams?: readonly MinimalTeam[];
}

function normalizeDate(value?: TimeInput | null): number {
  if (!value) return 0;

  const time = toEpochMs(value);
  return Number.isNaN(time) ? 0 : time;
}

function sortByNewestProject(a: MinimalProject, b: MinimalProject): number {
  return normalizeDate(b.createdAt) - normalizeDate(a.createdAt);
}

function latestProject(projects: readonly MinimalProject[]): MinimalProject | undefined {
  return [...projects].toSorted(sortByNewestProject)[0];
}

function projectsOf(organization: MinimalOrganization): MinimalProject[] {
  return (organization.teams ?? []).flatMap((team) => [...(team?.projects ?? [])]).filter(Boolean);
}

function projectBySlugOrLatest(
  organization: MinimalOrganization | undefined,
  slug: string | undefined,
): MinimalProject | undefined {
  if (!organization) return undefined;
  const allProjects = projectsOf(organization);
  const matching = slug
    ? latestProject(allProjects.filter((project) => project.slug === slug))
    : undefined;
  return matching ?? latestProject(allProjects);
}

/** The newest project with this slug in any of `organizations`, with the organization it is in. */
function findAddressed<TOrganization extends MinimalOrganization>(
  organizations: readonly TOrganization[],
  slug: string,
): { organization: TOrganization; project: MinimalProject } | undefined {
  for (const organization of organizations) {
    const project = latestProject(projectsOf(organization).filter((p) => p.slug === slug));
    if (project) return { organization, project };
  }
  return undefined;
}

/**
 * Get a project by slug (from router query `projectSlug`) or fallback to the latest-created
 * project of `organization`. A slug naming a project of another of `organizations` wins, with
 * its organization, so the setup token and the way out name the same project.
 */
export function useProjectBySlugOrLatest<TOrganization extends MinimalOrganization>(
  organization?: TOrganization,
  organizations?: readonly TOrganization[],
) {
  const router = useRouter();
  const query = router.query.projectSlug;
  const rawSlug = Array.isArray(query) ? query[0] : query;

  const project = useMemo(
    () => projectBySlugOrLatest(organization, rawSlug),
    [organization, rawSlug],
  );

  // The address names a project of another organization when the reader just created one.
  const addressedElsewhere = useMemo(
    () =>
      rawSlug && project?.slug !== rawSlug
        ? findAddressed(organizations ?? [], rawSlug)
        : undefined,
    [organizations, project, rawSlug],
  );

  if (addressedElsewhere) {
    const { organization: owner, project: addressed } = addressedElsewhere;
    return { project: addressed, organization: owner, slug: addressed.slug };
  }
  return { project, organization, slug: project?.slug ?? rawSlug ?? undefined };
}
