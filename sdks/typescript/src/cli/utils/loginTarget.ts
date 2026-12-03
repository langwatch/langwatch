/**
 * Where a command runs under a multi-organization login: which project, which organization, and
 * so which organization's key the request carries. Rules and copy: the spec below, ADR-210.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import type { GovernanceConfig, IndexedProject, LoginOrganization } from "./governance/config";
import { homeOrganization, organizationLabel } from "./governance/login-organizations";
import {
  ensureIndexed,
  findEverywhere,
  findInOrganization,
  indexedProjects,
  type ListOrganizationProjects,
  type LocatedProject,
  refreshProjectIndex,
  sameText,
  unindexedOrganizations,
} from "./loginProjectIndex";
import {
  ambiguousProjectError,
  notAccessibleError,
  organizationMismatchError,
  organizationNeededError,
  outsideLoginError,
  projectIndexUnknownError,
  projectNeededError,
  removedOrganizationError,
} from "./loginTargetRefusals";

export {
  indexedProjects,
  listProjectsWithKey,
  type ListOrganizationProjects,
  type LocatedProject,
  projectLabel,
  projectReference,
  refreshProjectIndex,
} from "./loginProjectIndex";
export {
  joinNames,
  LoginTargetError,
  type LoginTargetErrorCode,
  outsideLoginError,
  removedOrganizationError,
} from "./loginTargetRefusals";

export interface LoginTarget {
  organization: LoginOrganization;
  /** The project the request names; absent for an organization command with none at hand. */
  project?: IndexedProject;
  apiKey: string;
}

/** What the request asked for, in resolution order (see `resolveLoginTarget`). */
export interface LoginTargetRequest {
  cfg: GovernanceConfig;
  /** `--project`, else `LANGWATCH_PROJECT_ID`: an id, a unique slug, or org/project. */
  project?: string;
  /** `--org`, an id or a slug. */
  organization?: string;
  /** `LANGWATCH_ORG`. */
  envOrganization?: string;
  /** project: needs a project; organization: answers for one; elsewhere: machine-local. */
  scope: "project" | "organization" | "elsewhere";
  listProjects: ListOrganizationProjects;
  /** The command as typed, for the examples an error prints. */
  commandLine?: string;
}

const matchesOrg = (org: { id: string; slug?: string; name?: string }, wanted: string): boolean =>
  org.id === wanted || sameText(org.slug, wanted);

/** The organization a selector names among those the login reaches, if any. */
export const matchOrganization = (
  cfg: GovernanceConfig,
  wanted: string,
): LoginOrganization | undefined =>
  (cfg.organizations ?? []).find((candidate) => matchesOrg(candidate, wanted));

/** The organization a selector names among those the login reaches, or the refusal. */
export const findOrganization = (cfg: GovernanceConfig, wanted: string): LoginOrganization => {
  const org = matchOrganization(cfg, wanted);
  if (org) return org;
  const removed = (cfg.removed_organizations ?? []).find((gone) => matchesOrg(gone, wanted));
  if (removed) throw removedOrganizationError({ cfg, removed });
  throw outsideLoginError({ cfg, target: wanted });
};

interface LocateArgs {
  cfg: GovernanceConfig;
  wanted: string;
  listProjects: ListOrganizationProjects;
}

/** "org/project": only that organization is listed, and only when its index misses the project. */
const locateQualified = async ({
  cfg,
  wanted,
  listProjects,
}: LocateArgs): Promise<LocatedProject> => {
  const slash = wanted.indexOf("/");
  const organization = findOrganization(cfg, wanted.slice(0, slash));
  const projectPart = wanted.slice(slash + 1);
  let project = findInOrganization(organization, projectPart);
  if (!project) {
    await refreshProjectIndex({ cfg, listProjects, only: (org) => org.id === organization.id });
    project = findInOrganization(organization, projectPart);
  }
  if (project) return { organization, project };
  if (organization.projects === undefined) {
    throw projectIndexUnknownError({ organizations: [organization], wanted });
  }
  if (cfg.login_reach?.kind === "projects") throw outsideLoginError({ cfg, target: wanted });
  throw notAccessibleError(wanted);
};

/**
 * An id or a bare slug. A cached id is unique and answers at once; a slug is unique only once
 * every other organization is listed again (one listing each), as one may have gained the slug.
 */
const locateUnqualified = async ({
  cfg,
  wanted,
  listProjects,
}: LocateArgs): Promise<LocatedProject> => {
  const byId = indexedProjects(cfg).filter(({ project }) => project.id === wanted);
  if (byId.length === 1) return byId[0]!;
  const cached = findEverywhere(cfg, wanted);
  if (cached.length > 1) throw ambiguousProjectError({ wanted, matches: cached });
  const holder = cached[0]?.organization.id;
  const failed = await refreshProjectIndex({ cfg, listProjects, only: (org) => org.id !== holder });

  const matches = findEverywhere(cfg, wanted);
  if (matches.length > 1) throw ambiguousProjectError({ wanted, matches });
  // An organization that could not be listed again may hold the slug by now, cached or not.
  const unknown = [...new Set([...unindexedOrganizations(cfg), ...failed])];
  const match = matches[0];
  if (match && (match.project.id === wanted || unknown.length === 0)) return match;
  if (unknown.length > 0) throw projectIndexUnknownError({ organizations: unknown, wanted });
  throw notAccessibleError(wanted);
};

/** Resolve a project selector (id, unique slug, or org/project) to the project and its owner. */
export const locateProject = async ({
  cfg,
  selector,
  listProjects,
}: {
  cfg: GovernanceConfig;
  selector: string;
  listProjects: ListOrganizationProjects;
}): Promise<LocatedProject> => {
  const wanted = selector.trim();
  return wanted.indexOf("/") > 0
    ? locateQualified({ cfg, wanted, listProjects })
    : locateUnqualified({ cfg, wanted, listProjects });
};

const keyOf = (organization: LoginOrganization, cfg: GovernanceConfig): string => {
  if (organization.cli_api_key) return organization.cli_api_key;
  throw outsideLoginError({ cfg, target: organizationLabel(organization) });
};

const located = (
  cfg: GovernanceConfig,
  { organization, project }: LocatedProject,
): LoginTarget => ({ organization, project, apiKey: keyOf(organization, cfg) });

/** The default project, when it is still in an organization the login reaches. */
const defaultProject = (cfg: GovernanceConfig): LocatedProject | undefined => {
  const pick = cfg.default_project;
  if (!pick) return undefined;
  const organization = cfg.organizations?.find((org) => org.id === pick.organization_id);
  if (!organization) {
    const removed = cfg.removed_organizations?.find((gone) => gone.id === pick.organization_id);
    if (removed) throw removedOrganizationError({ cfg, removed });
    return undefined;
  }
  const project = organization.projects?.find((candidate) => candidate.id === pick.id) ?? {
    id: pick.id,
    slug: pick.id,
    name: pick.id,
  };
  return { organization, project };
};

/**
 * The target, in order. Project: `--project`/`LANGWATCH_PROJECT_ID`, the switch default, the only
 * project, else an error listing them. Organization: `--org`, the project's, `LANGWATCH_ORG`, the
 * switch default, the only one, else an error. `--org` against another org's project fails.
 */
export const resolveLoginTarget = async (request: LoginTargetRequest): Promise<LoginTarget> => {
  const { cfg, listProjects } = request;
  const flagOrg = request.organization?.trim()
    ? findOrganization(cfg, request.organization.trim())
    : undefined;

  const selector = request.project?.trim();
  if (selector) {
    const found = await locateProject({ cfg, selector, listProjects });
    if (flagOrg && found.organization.id !== flagOrg.id) {
      throw organizationMismatchError({ found, flagOrg });
    }
    return located(cfg, found);
  }

  return resolveWithoutSelector({ request, flagOrg });
};

/** No project named: the default, else the only project, else the organization's own target. */
const resolveWithoutSelector = async ({
  request,
  flagOrg,
}: {
  request: LoginTargetRequest;
  flagOrg: LoginOrganization | undefined;
}): Promise<LoginTarget> => {
  const { cfg, listProjects, scope } = request;
  // `--org` elsewhere never looks at the default, which may sit in an organization the login lost.
  const pinned =
    !flagOrg || flagOrg.id === cfg.default_project?.organization_id
      ? defaultProject(cfg)
      : undefined;
  if (pinned) return located(cfg, pinned);

  const envOrg = request.envOrganization?.trim()
    ? findOrganization(cfg, request.envOrganization.trim())
    : undefined;
  const defaultOrg = cfg.organizations?.find((org) => org.id === cfg.default_organization?.id);
  const narrowedTo = flagOrg ?? envOrg ?? defaultOrg;

  await ensureIndexed(cfg, listProjects);
  const inScope = (organization: LoginOrganization): boolean =>
    !narrowedTo || organization.id === narrowedTo.id;
  const candidates = indexedProjects(cfg).filter(({ organization }) => inScope(organization));
  if (scope === "project") {
    const unknown = unindexedOrganizations(cfg).filter(inScope);
    if (unknown.length > 0) throw projectIndexUnknownError({ organizations: unknown });
    if (candidates.length === 1) return located(cfg, candidates[0]!);
    throw projectNeededError({ candidates, commandLine: request.commandLine });
  }

  const orgs = cfg.organizations ?? [];
  const organization =
    narrowedTo ??
    (orgs.length === 1 ? orgs[0] : undefined) ??
    (scope === "elsewhere" ? homeOrganization(cfg) : undefined);
  if (!organization) throw organizationNeededError(cfg);
  const inOrg = candidates.filter((candidate) => candidate.organization.id === organization.id);
  const project =
    organization.personal_project ?? (inOrg.length === 1 ? inOrg[0]!.project : undefined);
  return { organization, project, apiKey: keyOf(organization, cfg) };
};
