import chalk from "chalk";

import { commandAuthError } from "@/cli/utils/errorOutput";
import {
  loadConfig,
  isLoggedIn,
  type GovernanceConfig,
  type RemovedOrganization,
  type LoginOrganization,
  saveConfig,
} from "@/cli/utils/governance/config";
import {
  isMultiOrganizationLogin,
  organizationLabel,
  roleLabel,
} from "@/cli/utils/governance/login-organizations";
import {
  indexedProjects,
  type ListOrganizationProjects,
  listProjectsWithKey,
  projectLabel,
  refreshProjectIndex,
} from "@/cli/utils/loginTarget";
import type { CommandResult } from "@/cli/utils/output";

const MANAGEMENT_PERMISSIONS = ["organization:manage", "team:manage"];

const hasManagement = (cfg: GovernanceConfig): boolean =>
  (cfg.organizations ?? []).some((org) =>
    org.cli_api_key_scope?.permissions?.some((perm) => MANAGEMENT_PERMISSIONS.includes(perm)),
  );

const REMOVED_REASON: Record<string, string> = {
  revoked: "an admin there removed this login",
  offboarded: "you are no longer a member",
  expired: "its session limit ended this login there",
};

/** Why the login lost an organization; an expiry names the limit when the server sent it. */
const removedWords = (gone: RemovedOrganization): string => {
  const days = gone.session_limit_days;
  if (gone.reason === "expired" && days) {
    return `its ${days}-day session limit ended this login there`;
  }
  return REMOVED_REASON[gone.reason] ?? gone.reason;
};

const reachWords = (cfg: GovernanceConfig): string => {
  const reach = cfg.login_reach;
  if (reach?.kind === "organizations") return "reaches some of your organizations";
  if (reach?.kind === "projects") {
    return `reaches ${reach.project_ids.length} project${reach.project_ids.length === 1 ? "" : "s"}`;
  }
  return "reaches all your organizations";
};

const approvedOn = (cfg: GovernanceConfig): string | undefined =>
  cfg.login_approved_at
    ? new Date(cfg.login_approved_at * 1000).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : undefined;

const defaultLocated = (cfg: GovernanceConfig) =>
  indexedProjects(cfg).find(({ project }) => project.id === cfg.default_project?.id);

/** The default as `whoami` shows it: the project when one is picked, else the organization. */
const defaultWords = (cfg: GovernanceConfig, pinned: ReturnType<typeof defaultLocated>): string => {
  if (pinned) return chalk.bold(projectLabel(pinned));
  const org = cfg.organizations?.find((candidate) => candidate.id === cfg.default_organization?.id);
  return org ? chalk.bold(organizationLabel(org)) : "none";
};

/** The human lines of a multi-organization login, as `langwatch whoami` prints them. */
export const organizationLoginLines = (cfg: GovernanceConfig): string[] => {
  const pinned = defaultLocated(cfg);
  const loginLine = [
    cfg.login_device,
    approvedOn(cfg) && `approved ${approvedOn(cfg)}`,
    reachWords(cfg),
  ]
    .filter(Boolean)
    .join(", ");
  const orgs = cfg.organizations ?? [];
  const nameWidth =
    Math.max("ORGANIZATION".length, ...orgs.map((org) => organizationLabel(org).length)) + 3;
  const roleWidth = Math.max("ROLE".length, ...orgs.map((org) => roleLabel(org.role).length)) + 3;
  const projectsOf = (org: LoginOrganization): string =>
    (org.projects ?? [])
      .map((project) =>
        project.id === cfg.default_project?.id
          ? `${chalk.bold(project.slug)}  ${chalk.green("← default")}`
          : project.slug,
      )
      .join(", ");
  return [
    ...(cfg.user?.email ? [`User:      ${cfg.user.email}`] : []),
    `Login:     ${loginLine}`,
    `Default:   ${defaultWords(cfg, pinned)}  ${chalk.gray("(langwatch switch)")}`,
    "",
    chalk.gray(`${"ORGANIZATION".padEnd(nameWidth)}${"ROLE".padEnd(roleWidth)}PROJECTS`),
    ...orgs.map(
      (org) =>
        `${organizationLabel(org).padEnd(nameWidth)}${roleLabel(org.role).padEnd(roleWidth)}${projectsOf(org)}`,
    ),
    ...(cfg.removed_organizations ?? []).map((gone) =>
      chalk.gray(`${organizationLabel(gone).padEnd(nameWidth)}removed: ${removedWords(gone)}`),
    ),
    "",
    chalk.gray(
      hasManagement(cfg)
        ? "Management: on where you hold it"
        : "Management: off (langwatch login --management turns it on)",
    ),
  ];
};

/** An organization key's reach and permissions, for `-o json`; never the key itself. */
const scopeJson = (org: LoginOrganization): Record<string, unknown> => {
  const scope = org.cli_api_key_scope;
  if (!scope) return {};
  return {
    scope: {
      kind: scope.kind,
      project_ids: scope.project_ids,
      ...(scope.permissions ? { permissions: scope.permissions } : {}),
    },
  };
};

/** The `-o json` view of a multi-organization login: names, roles and projects, never a key. */
const organizationLoginJson = (cfg: GovernanceConfig): Record<string, unknown> => ({
  ...(cfg.login_reach ? { login_reach: cfg.login_reach } : {}),
  default_project: cfg.default_project ?? null,
  default_organization: cfg.default_organization ?? null,
  organizations: (cfg.organizations ?? []).map((org) => ({
    id: org.id,
    ...(org.slug ? { slug: org.slug } : {}),
    ...(org.name ? { name: org.name } : {}),
    ...(org.role ? { role: org.role } : {}),
    ...scopeJson(org),
    projects: (org.projects ?? []).map(({ id, slug, name }) => ({ id, slug, name })),
  })),
  removed_organizations: (cfg.removed_organizations ?? []).map(({ id, slug, name, reason }) => ({
    id,
    ...(slug ? { slug } : {}),
    ...(name ? { name } : {}),
    reason,
  })),
});

/**
 * One line for what the login key reaches: the scope picked at approval,
 * otherwise invisible until a `--project` fails. Nothing is printed when
 * the field is absent -- no reach to state either way.
 */
export const loginKeyScopeLine = (
  scope: GovernanceConfig["cli_api_key_scope"],
): string | undefined => {
  if (!scope) return undefined;
  if (scope.kind === "organization") return "Login key:    whole organization";
  const count = scope.project_ids.length;
  return `Login key:    ${count} project${count === 1 ? "" : "s"}`;
};

/**
 * One line for what the login key can DO. "Whole organization" states
 * reach, not power: the key's permission list picked at approval, so a
 * covered command's 403 doesn't surprise. Absent when the login predates it.
 */
export const loginKeyPermissionsLine = (
  scope: GovernanceConfig["cli_api_key_scope"],
): string | undefined => {
  if (!scope?.permissions || scope.permissions.length === 0) return undefined;
  return `Permissions:  ${[...scope.permissions].toSorted().join(", ")}`;
};

/**
 * Whichever of the named fields the config holds, or nothing when it holds
 * none: a group with no field is omitted rather than emitted as `{}`.
 */
const definedFields = (
  fields: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined => {
  const held = Object.entries(fields).filter(([, value]) => value !== undefined);
  return held.length > 0 ? Object.fromEntries(held) : undefined;
};

/**
 * The `-o json` document, field by field from an explicit allowlist and never
 * a spread of `cfg` — which is a credential store, so a spread would publish
 * the next secret it grows.
 */
const buildWhoamiJson = (cfg: GovernanceConfig): Record<string, unknown> => {
  const user = definedFields({
    id: cfg.user?.id,
    email: cfg.user?.email,
    name: cfg.user?.name,
  });
  const organization = definedFields({
    id: cfg.organization?.id,
    slug: cfg.organization?.slug,
    name: cfg.organization?.name,
  });
  const personalProject = definedFields({
    id: cfg.personal_project?.id,
    slug: cfg.personal_project?.slug,
    name: cfg.personal_project?.name,
  });
  const scope = definedFields({
    kind: cfg.cli_api_key_scope?.kind,
    project_ids: cfg.cli_api_key_scope?.project_ids,
    permissions: cfg.cli_api_key_scope?.permissions,
  });

  return {
    ...(user ? { user } : {}),
    ...(organization ? { organization } : {}),
    ...(personalProject ? { personal_project: personalProject } : {}),
    ...(scope ? { cli_api_key_scope: scope } : {}),
    ...(cfg.gateway_url === undefined ? {} : { gateway_url: cfg.gateway_url }),
    ...(cfg.control_plane_url === undefined ? {} : { control_plane_url: cfg.control_plane_url }),
  };
};

/** `whoami` for a multi-organization login: lists each organization's projects first. */
const organizationLoginResult = async ({
  cfg,
  listProjects,
}: {
  cfg: GovernanceConfig;
  listProjects?: ListOrganizationProjects;
}): Promise<CommandResult> => {
  await refreshProjectIndex({
    cfg,
    listProjects: listProjects ?? listProjectsWithKey(cfg.control_plane_url),
  });
  try {
    saveConfig(cfg);
  } catch {
    void 0;
  }
  return {
    data: { ...buildWhoamiJson(cfg), ...organizationLoginJson(cfg) },
    table: () => {
      for (const line of organizationLoginLines(cfg)) console.log(line);
    },
  };
};

/**
 * `langwatch whoami` — the persisted device-flow identity on the output port:
 * the allowlisted fields as `data`, the human lines as `table`, a logged-out
 * run thrown through the port's error shape.
 */
export const whoamiCommand = async ({
  listProjects,
}: { listProjects?: ListOrganizationProjects } = {}): Promise<CommandResult> => {
  const cfg = loadConfig();
  if (!isLoggedIn(cfg)) {
    // Thrown, not returned: `program.ts` renders it through
    // `reportCommandError`, and the brand is what keeps a local precondition
    // from being read as a `network_error`.
    const message =
      "Not logged in. Run `langwatch login --device` to sign in via your company SSO.";
    throw Object.assign(new Error(message), commandAuthError(message));
  }

  if (isMultiOrganizationLogin(cfg)) return organizationLoginResult({ cfg, listProjects });

  return {
    data: buildWhoamiJson(cfg),
    table: () => {
      if (cfg.user?.email) console.log(`User:         ${cfg.user.email}`);
      if (cfg.user?.name) console.log(`Name:         ${cfg.user.name}`);
      if (cfg.organization?.name) {
        console.log(`Organization: ${cfg.organization.name}`);
      }
      const scopeLine = loginKeyScopeLine(cfg.cli_api_key_scope);
      if (scopeLine) console.log(scopeLine);
      const permissionsLine = loginKeyPermissionsLine(cfg.cli_api_key_scope);
      if (permissionsLine) console.log(permissionsLine);
      console.log(`Gateway:      ${cfg.gateway_url}`);
      console.log(`Dashboard:    ${cfg.control_plane_url}`);
      if (cfg.default_personal_vk?.prefix) {
        console.log(`Personal VK:  ${cfg.default_personal_vk.prefix}…`);
      }
      console.log(
        chalk.gray(
          "This login reaches one organization. `langwatch login` reaches all your organizations.",
        ),
      );
    },
  };
};
