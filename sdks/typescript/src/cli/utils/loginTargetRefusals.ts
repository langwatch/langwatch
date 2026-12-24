/**
 * The refusals of a multi-organization login: each says what went wrong and the way out, which
 * prints under the headline. Copy: the spec below, ADR-212.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import type { GovernanceConfig, LoginOrganization, RemovedOrganization } from "./governance/config";
import { organizationLabel } from "./governance/login-organizations";
import { indexedProjects, type LocatedProject, projectReference } from "./loginProjectIndex";

export type LoginTargetErrorCode =
  | "project_needed"
  | "project_ambiguous"
  | "project_not_accessible"
  | "project_index_unknown"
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

const daysText = (days: number): string => (days === 1 ? "1 day" : `${days} days`);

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

export const notAccessibleError = (wanted: string): LoginTargetError =>
  new LoginTargetError(
    "project_not_accessible",
    `no project this login reaches matches "${wanted}".`,
    ["List the projects your login reaches:", "  langwatch whoami"],
    { project: wanted },
  );

export const ambiguousProjectError = ({
  wanted,
  matches,
}: {
  wanted: string;
  matches: LocatedProject[];
}): LoginTargetError => {
  const references = matches.map(projectReference);
  return new LoginTargetError(
    "project_ambiguous",
    `"${wanted}" matches ${matches.length} projects: ${references.join(", ")}.`,
    [`Name it with its organization: --project ${references[0]}`],
    { project: wanted, matches: references },
  );
};

/** The refusal while an organization's project list is unknown, so no match can be trusted. */
export const projectIndexUnknownError = ({
  organizations,
  wanted,
}: {
  organizations: LoginOrganization[];
  wanted?: string;
}): LoginTargetError => {
  const names = joinNames(organizations.map(organizationLabel));
  const why = wanted
    ? `so the CLI cannot tell which project "${wanted}" is`
    : "so the CLI cannot pick a project for you";
  return new LoginTargetError(
    "project_index_unknown",
    `the projects in ${names} could not be listed, ${why}.`,
    [
      "Name the project with its organization:",
      "  --project <org>/<project>",
      "Or try again in a moment.",
    ],
    { organizations: organizations.map((org) => org.id), ...(wanted ? { project: wanted } : {}) },
  );
};

/** The refusal for a project command with nothing to say which project: lists the choices. */
export const projectNeededError = ({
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

export const organizationNeededError = (cfg: GovernanceConfig): LoginTargetError => {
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

export const organizationMismatchError = ({
  found,
  flagOrg,
}: {
  found: LocatedProject;
  flagOrg: LoginOrganization;
}): LoginTargetError =>
  new LoginTargetError(
    "organization_mismatch",
    `${found.project.slug} is in ${organizationLabel(found.organization)}, not ${organizationLabel(flagOrg)}.`,
    [`Drop --org, or name a project in ${organizationLabel(flagOrg)}.`],
    { project: found.project.id, organization: flagOrg.id },
  );
