/**
 * Where a command runs under a multi-organization login: which project, which organization, and
 * so which organization's key the request carries. Rules and copy: the spec below, ADR-210.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import {
  ProjectsApiService,
  type Project,
} from "@/client-sdk/services/projects/projects-api.service";

import type {
  GovernanceConfig,
  IndexedProject,
  LoginOrganization,
  RemovedOrganization,
} from "./governance/config";
import { homeOrganization, organizationLabel } from "./governance/login-organizations";

export type LoginTargetErrorCode =
  | "project_needed"
  | "project_ambiguous"
  | "project_not_accessible"
  | "organization_needed"
  | "organization_mismatch"
  | "outside_login"
  | "organization_removed";

/** A target the login cannot answer; `lines` are the way out, printed under the headline. */
export class LoginTargetError extends Error {
  constructor(
    public readonly code: LoginTargetErrorCode,
    message: string,
    public readonly lines: string[] = [],
    public readonly meta: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "LoginTargetError";
  }
}

/** Lists the projects one organization's key reaches, filtered server side by the live role. */
export type ListOrganizationProjects = (org: LoginOrganization) => Promise<IndexedProject[]>;

/** A project the login reaches, with the organization that owns it. */
export interface LocatedProject {
  organization: LoginOrganization;
  project: IndexedProject;
}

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

const sameText = (a: string | undefined, b: string): boolean =>
  a?.toLowerCase() === b.toLowerCase();

const matchesOrg = (org: { id: string; slug?: string; name?: string }, wanted: string): boolean =>
  org.id === wanted || sameText(org.slug, wanted);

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

/** Re-list every organization (or the named ones) and store the index on `cfg`. */
export const refreshProjectIndex = async ({
  cfg,
  listProjects,
  only,
}: {
  cfg: GovernanceConfig;
  listProjects: ListOrganizationProjects;
  only?: (org: LoginOrganization) => boolean;
}): Promise<void> => {
  for (const org of cfg.organizations ?? []) {
    if (only && !only(org)) continue;
    try {
      org.projects = await listProjects(org);
    } catch {
      // A refused or offline listing keeps what was known; resolution then says what it can.
      org.projects ??= [];
    }
  }
};

const ensureIndexed = async (
  cfg: GovernanceConfig,
  listProjects: ListOrganizationProjects,
): Promise<boolean> => {
  const missing = (cfg.organizations ?? []).some((org) => org.projects === undefined);
  if (!missing) return false;
  await refreshProjectIndex({ cfg, listProjects, only: (org) => org.projects === undefined });
  return true;
};

/** The organizations a login reaches, as a sentence: "LangWatch and Sam Rivera Personal". */
export const joinNames = (names: string[]): string => {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

const otherOrganizations = (cfg: GovernanceConfig, exceptId?: string): string[] =>
  (cfg.organizations ?? []).filter((org) => org.id !== exceptId).map(organizationLabel);

const approvedOn = (cfg: GovernanceConfig): string | undefined => {
  if (!cfg.login_approved_at) return undefined;
  return new Date(cfg.login_approved_at * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
};

/** "box, 2 Dec 2026": which login this is, for the error that says what it reaches. */
const loginName = (cfg: GovernanceConfig): string | undefined => {
  const parts = [cfg.login_device, approvedOn(cfg)].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : undefined;
};

/** What the login reaches, as the scope error says it. */
const reachPhrase = (cfg: GovernanceConfig): string => {
  if (cfg.login_reach?.kind === "projects") {
    const names = indexedProjects(cfg).map(projectReference);
    return names.length > 0 ? joinNames(names) : `${cfg.login_reach.project_ids.length} projects`;
  }
  return joinNames(otherOrganizations(cfg));
};

/** The refusal for an organization or project outside the login: one command fixes it. */
export const outsideLoginError = ({
  cfg,
  target,
}: {
  cfg: GovernanceConfig;
  target: string;
}): LoginTargetError => {
  const which = loginName(cfg);
  return new LoginTargetError(
    "outside_login",
    `this login does not reach ${target}.`,
    [
      `You approved it for ${reachPhrase(cfg)} only${which ? ` (${which})` : ""}.`,
      "",
      `To reach ${target} too, log in again. This replaces the login on this machine:`,
      "  langwatch login",
    ],
    { target, reach: cfg.login_reach?.kind },
  );
};

/** The refusal for an organization the login lost: an admin, not a new login, fixes most. */
export const removedOrganizationError = ({
  cfg,
  removed,
}: {
  cfg: GovernanceConfig;
  removed: RemovedOrganization;
}): LoginTargetError => {
  const name = organizationLabel(removed);
  const others = joinNames(otherOrganizations(cfg, removed.id));
  const meta = { organization: removed.id, reason: removed.reason };
  if (removed.reason === "revoked") {
    return new LoginTargetError(
      "organization_removed",
      `an ${name} admin removed this login's access to ${name}.`,
      others ? [`It still works in ${others}.`] : [],
      meta,
    );
  }
  if (removed.reason === "offboarded") {
    return new LoginTargetError(
      "organization_removed",
      `you are no longer a member of ${name}.`,
      [
        ...(others ? [`Your login still works in ${others}.`] : []),
        `Ask an ${name} admin to add you back. Logging in again won't help.`,
      ],
      meta,
    );
  }
  const lasted = removed.session_limit_days
    ? ` after ${daysText(removed.session_limit_days)}, its session limit`
    : "";
  return new LoginTargetError(
    "organization_removed",
    `${name} ended this login's session there${lasted}.`,
    [
      ...(others ? [`It still works in ${others}.`] : []),
      `Run \`langwatch login\` to reach ${name} again.`,
    ],
    meta,
  );
};

const daysText = (days: number): string => (days === 1 ? "1 day" : `${days} days`);

/** The organization a selector names among those the login reaches, or the refusal. */
export const findOrganization = (cfg: GovernanceConfig, wanted: string): LoginOrganization => {
  const org = (cfg.organizations ?? []).find((candidate) => matchesOrg(candidate, wanted));
  if (org) return org;
  const removed = (cfg.removed_organizations ?? []).find((gone) => matchesOrg(gone, wanted));
  if (removed) throw removedOrganizationError({ cfg, removed });
  throw outsideLoginError({ cfg, target: wanted });
};

const findInOrganization = (org: LoginOrganization, wanted: string): IndexedProject | undefined =>
  org.projects?.find((project) => project.id === wanted) ??
  org.projects?.find((project) => sameText(project.slug, wanted));

const findEverywhere = (cfg: GovernanceConfig, wanted: string): LocatedProject[] => {
  const all = indexedProjects(cfg);
  const byId = all.filter(({ project }) => project.id === wanted);
  return byId.length > 0 ? byId : all.filter(({ project }) => sameText(project.slug, wanted));
};

const notAccessible = (wanted: string): LoginTargetError =>
  new LoginTargetError(
    "project_not_accessible",
    `no project this login reaches matches "${wanted}".`,
    ["List the projects your login reaches:", "  langwatch whoami"],
    { project: wanted },
  );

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
  const slash = wanted.indexOf("/");
  await ensureIndexed(cfg, listProjects);

  if (slash > 0) {
    const organization = findOrganization(cfg, wanted.slice(0, slash));
    const projectPart = wanted.slice(slash + 1);
    let project = findInOrganization(organization, projectPart);
    if (!project) {
      await refreshProjectIndex({ cfg, listProjects, only: (org) => org === organization });
      project = findInOrganization(organization, projectPart);
    }
    if (project) return { organization, project };
    if (cfg.login_reach?.kind === "projects") throw outsideLoginError({ cfg, target: wanted });
    throw notAccessible(wanted);
  }

  let matches = findEverywhere(cfg, wanted);
  if (matches.length === 0) {
    await refreshProjectIndex({ cfg, listProjects });
    matches = findEverywhere(cfg, wanted);
  }
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) throw notAccessible(wanted);
  const references = matches.map(projectReference);
  throw new LoginTargetError(
    "project_ambiguous",
    `"${wanted}" matches ${matches.length} projects: ${references.join(", ")}.`,
    [`Name it with its organization: --project ${references[0]}`],
    { project: wanted, matches: references },
  );
};

/** The refusal for a project command with nothing to say which project: lists the choices. */
const projectNeededError = ({
  candidates,
  commandLine,
}: {
  candidates: LocatedProject[];
  commandLine?: string;
}): LoginTargetError => {
  const command = commandLine ?? "langwatch <command>";
  const shown = candidates.slice(0, 2);
  const more = candidates.length - shown.length;
  return new LoginTargetError(
    "project_needed",
    "this command needs a project, and you have no default.",
    [
      `Your login reaches ${candidates.length} project${candidates.length === 1 ? "" : "s"}. Pick one for this command:`,
      ...shown.map((located) => `  ${command} --project ${projectReference(located)}`),
      ...(more > 0 ? [`  ... ${more} more: langwatch projects list`] : []),
      "Or set a default once:",
      "  langwatch switch",
    ],
    { projects: candidates.map(projectReference) },
  );
};

const organizationNeededError = (cfg: GovernanceConfig): LoginTargetError => {
  const orgs = cfg.organizations ?? [];
  return new LoginTargetError(
    "organization_needed",
    `this command needs an organization, and your login reaches ${orgs.length}.`,
    [
      "Pick one for this command:",
      ...orgs.map((org) => `  --org ${org.slug ?? org.id}   (${organizationLabel(org)})`),
      "Or set a default once:",
      "  langwatch switch --org <slug>",
    ],
    { organizations: orgs.map((org) => org.slug ?? org.id) },
  );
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
      throw new LoginTargetError(
        "organization_mismatch",
        `${found.project.slug} is in ${organizationLabel(found.organization)}, not ${organizationLabel(flagOrg)}.`,
        [`Drop --org, or name a project in ${organizationLabel(flagOrg)}.`],
        { project: found.project.id, organization: flagOrg.id },
      );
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
  const pinned = defaultProject(cfg);
  if (pinned && (!flagOrg || pinned.organization.id === flagOrg.id)) return located(cfg, pinned);

  const envOrg = request.envOrganization?.trim()
    ? findOrganization(cfg, request.envOrganization.trim())
    : undefined;
  const defaultOrg = cfg.organizations?.find((org) => org.id === cfg.default_organization?.id);
  const narrowedTo = flagOrg ?? envOrg ?? defaultOrg;

  await ensureIndexed(cfg, listProjects);
  const candidates = indexedProjects(cfg).filter(
    ({ organization }) => !narrowedTo || organization.id === narrowedTo.id,
  );
  if (scope === "project") {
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
