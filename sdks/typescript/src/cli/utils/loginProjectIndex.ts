/**
 * The project index of a multi-organization login: which projects each organization's key reaches,
 * listed live and kept on the config. `projects` undefined means the listing is unknown.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import {
  ProjectsApiService,
  type Project,
} from "@/client-sdk/services/projects/projects-api.service";

import type { GovernanceConfig, IndexedProject, LoginOrganization } from "./governance/config";
import { organizationLabel } from "./governance/login-organizations";

/** Lists the projects one organization's key reaches, filtered server side by the live role. */
export type ListOrganizationProjects = (org: LoginOrganization) => Promise<IndexedProject[]>;

/** A project the login reaches, with the organization that owns it. */
export interface LocatedProject {
  organization: LoginOrganization;
  project: IndexedProject;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 50;

/** The real listing: `GET /api/v1/projects` with the organization's own key. */
export const listProjectsWithKey =
  (endpoint: string): ListOrganizationProjects =>
  async (org) => {
    if (!org.cli_api_key) return [];
    const service = new ProjectsApiService({ endpoint, apiKey: org.cli_api_key });
    const collected: Project[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await service.list({ page, limit: PAGE_SIZE });
      collected.push(...result.data);
      if (page >= (result.pagination.totalPages || 1) || result.data.length === 0) break;
    }
    return collected.map(({ id, slug, name }) => ({ id, slug, name }));
  };

export const sameText = (a: string | undefined, b: string): boolean =>
  a?.toLowerCase() === b.toLowerCase();

/** "LangWatch / langy", the way every screen names a project. */
export const projectLabel = ({ organization, project }: LocatedProject): string =>
  `${organizationLabel(organization)} / ${project.slug}`;

/** "langwatch/langy", the way `--project` and `switch` take it. */
export const projectReference = ({ organization, project }: LocatedProject): string =>
  `${organization.slug ?? organization.id}/${project.slug}`;

/** Every project the login reaches, from the index. */
export const indexedProjects = (cfg: GovernanceConfig): LocatedProject[] =>
  (cfg.organizations ?? []).flatMap((organization) =>
    (organization.projects ?? []).map((project) => ({ organization, project })),
  );

/** The organizations whose projects were never listed, or whose first listing failed. */
export const unindexedOrganizations = (cfg: GovernanceConfig): LoginOrganization[] =>
  (cfg.organizations ?? []).filter((org) => org.projects === undefined);

/** Re-list every organization (or the named ones), store the index, return those that failed. */
export const refreshProjectIndex = async ({
  cfg,
  listProjects,
  only,
}: {
  cfg: GovernanceConfig;
  listProjects: ListOrganizationProjects;
  only?: (org: LoginOrganization) => boolean;
}): Promise<LoginOrganization[]> => {
  const failed: LoginOrganization[] = [];
  for (const org of cfg.organizations ?? []) {
    if (only && !only(org)) continue;
    try {
      org.projects = await listProjects(org);
    } catch {
      // A refused or offline listing keeps what was known; never known stays unknown, not empty.
      failed.push(org);
    }
  }
  return failed;
};

/** Lists the organizations never listed yet. */
export const ensureIndexed = async (
  cfg: GovernanceConfig,
  listProjects: ListOrganizationProjects,
): Promise<void> => {
  if (unindexedOrganizations(cfg).length === 0) return;
  await refreshProjectIndex({ cfg, listProjects, only: (org) => org.projects === undefined });
};

/** A project of one organization, by id or slug. */
export const findInOrganization = (
  org: LoginOrganization,
  wanted: string,
): IndexedProject | undefined =>
  org.projects?.find((project) => project.id === wanted) ??
  org.projects?.find((project) => sameText(project.slug, wanted));

/** Every indexed project with this id, else every one with this slug. */
export const findEverywhere = (cfg: GovernanceConfig, wanted: string): LocatedProject[] => {
  const all = indexedProjects(cfg);
  const byId = all.filter(({ project }) => project.id === wanted);
  return byId.length > 0 ? byId : all.filter(({ project }) => sameText(project.slug, wanted));
};
