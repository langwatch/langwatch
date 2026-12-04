/**
 * The multi-organization login as config.json keeps it: one key per organization, stored at the
 * exchange and merged at each refresh. The legacy one-organization fields always mirror the home.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import type {
  CliApiKeyScope,
  GovernanceConfig,
  LoginOrganization,
  LoginReach,
  RemovedOrganization,
} from "./config";
import type {
  ExchangeCliApiKeyScope,
  ExchangeLogin,
  ExchangeLoginOrganization,
} from "./device-flow";

/** Whether the stored login reaches organizations one key each (a login from this change on). */
export const isMultiOrganizationLogin = (cfg: GovernanceConfig): boolean =>
  Array.isArray(cfg.organizations) && cfg.organizations.length > 0;

/** The organization the login is anchored at: the access token, personal project and AI tools. */
export const homeOrganization = (cfg: GovernanceConfig): LoginOrganization | undefined => {
  const orgs = cfg.organizations ?? [];
  return orgs.find((org) => org.id === cfg.organization?.id) ?? orgs[0];
};

/** An organization's display name: its name, else slug, else id. */
export const organizationLabel = (org: { id: string; name?: string; slug?: string }): string =>
  org.name ?? org.slug ?? org.id;

const toScope = (scope: ExchangeCliApiKeyScope | undefined): CliApiKeyScope | undefined =>
  scope
    ? {
        kind: scope.kind,
        project_ids: scope.project_ids ?? [],
        ...(Array.isArray(scope.permissions) ? { permissions: scope.permissions } : {}),
      }
    : undefined;

const toReach = (reach: ExchangeLogin["reach"]): LoginReach | undefined => {
  if (!reach) return undefined;
  if (reach.kind === "organizations") {
    return { kind: "organizations", organization_ids: [...(reach.organization_ids ?? [])] };
  }
  if (reach.kind === "projects") {
    return { kind: "projects", project_ids: [...(reach.project_ids ?? [])] };
  }
  return { kind: "all" };
};

/** One organization part, merged over what was stored: a refresh omits keys it did not mint. */
const mergePart = (
  incoming: ExchangeLoginOrganization,
  stored: LoginOrganization | undefined,
): LoginOrganization => {
  const key = [incoming.cli_api_key?.trim(), stored?.cli_api_key].find((value) => !!value);
  const scope = incoming.cli_api_key
    ? toScope(incoming.cli_api_key_scope)
    : stored?.cli_api_key_scope;
  const personal = incoming.personal_project ?? stored?.personal_project;
  return {
    id: incoming.id,
    ...((incoming.name ?? stored?.name) ? { name: incoming.name ?? stored?.name } : {}),
    ...((incoming.slug ?? stored?.slug) ? { slug: incoming.slug ?? stored?.slug } : {}),
    ...((incoming.role ?? stored?.role) ? { role: incoming.role ?? stored?.role } : {}),
    ...(key ? { cli_api_key: key } : {}),
    ...(key && scope ? { cli_api_key_scope: scope } : {}),
    ...(personal
      ? { personal_project: { id: personal.id, slug: personal.slug, name: personal.name } }
      : {}),
    ...(stored?.projects ? { projects: stored.projects } : {}),
  };
};

const toRemoved = (removed: ExchangeLogin["removed"]): RemovedOrganization[] =>
  (removed ?? [])
    .filter((org) => typeof org?.id === "string")
    .map((org) => ({
      id: org.id,
      ...(org.name ? { name: org.name } : {}),
      ...(org.slug ? { slug: org.slug } : {}),
      reason: org.reason,
      ...(typeof org.session_limit_days === "number" && org.session_limit_days > 0
        ? { session_limit_days: org.session_limit_days }
        : {}),
    }));

/** Point the legacy one-organization fields at the home part, so older code paths keep working. */
const mirrorHome = (cfg: GovernanceConfig, homeId: string | undefined): void => {
  const home = cfg.organizations?.find((org) => org.id === homeId) ?? cfg.organizations?.[0];
  if (!home) return;
  const homeChanged = cfg.organization?.id !== home.id;
  cfg.organization = { id: home.id, slug: home.slug, name: home.name };
  if (home.cli_api_key) {
    cfg.cli_api_key = home.cli_api_key;
    if (home.cli_api_key_scope) cfg.cli_api_key_scope = home.cli_api_key_scope;
    else delete cfg.cli_api_key_scope;
  } else {
    delete cfg.cli_api_key;
    delete cfg.cli_api_key_scope;
  }
  if (homeChanged) {
    // AI tools run as the home organization: its keys and tool policies end with it.
    delete cfg.personal_project;
    delete cfg.default_personal_vk;
    delete cfg.default_personal_ingest_keys;
    delete cfg.tool_policies;
  }
  if (home.personal_project && cfg.personal_project?.id !== home.personal_project.id) {
    cfg.personal_project = { ...home.personal_project };
  }
};

/**
 * Store the exchange's `login` on a config whose top-level fields the exchange just filled. A
 * default survives a new login only for the same person and an organization the login still
 * reaches. No `login` (an older server) clears every multi-organization field.
 */
export const storeExchangeLogin = ({
  cfg,
  login,
  previousUserId,
  device,
  nowSeconds = Math.floor(Date.now() / 1000),
}: {
  cfg: GovernanceConfig;
  login: ExchangeLogin | undefined;
  previousUserId: string | undefined;
  device?: string;
  nowSeconds?: number;
}): void => {
  const samePerson = previousUserId !== undefined && previousUserId === cfg.user?.id;
  const previousDefaultProject = samePerson ? cfg.default_project : undefined;
  const previousDefaultOrg = samePerson ? cfg.default_organization : undefined;
  for (const field of [
    "organizations",
    "login_reach",
    "login_device",
    "login_approved_at",
    "login_validated_at",
    "removed_organizations",
    "default_project",
    "default_organization",
  ] as const) {
    delete cfg[field];
  }
  const parts = (login?.organizations ?? []).filter((org) => typeof org?.id === "string");
  if (!login || parts.length === 0) return;

  cfg.organizations = parts.map((org) => mergePart(org, undefined));
  const reach = toReach(login.reach);
  if (reach) cfg.login_reach = reach;
  if (device) cfg.login_device = device;
  cfg.login_approved_at = nowSeconds;
  cfg.login_validated_at = nowSeconds;
  const removed = toRemoved(login.removed);
  if (removed.length > 0) cfg.removed_organizations = removed;

  const reached = new Set(cfg.organizations.map((org) => org.id));
  if (previousDefaultProject && reached.has(previousDefaultProject.organization_id)) {
    cfg.default_project = previousDefaultProject;
  }
  if (previousDefaultOrg && reached.has(previousDefaultOrg.id)) {
    cfg.default_organization = previousDefaultOrg;
  }
  mirrorHome(cfg, login.default_organization_id ?? cfg.organization?.id);
};

/**
 * Merge a refresh's `login`: stored keys stay, keys minted at this refresh are added, and parts
 * the login lost move to `removed_organizations` with the reason the server gave.
 */
export const mergeRefreshLogin = ({
  cfg,
  login,
  nowSeconds = Math.floor(Date.now() / 1000),
}: {
  cfg: GovernanceConfig;
  login: ExchangeLogin;
  nowSeconds?: number;
}): void => {
  const stored = new Map((cfg.organizations ?? []).map((org) => [org.id, org]));
  cfg.organizations = (login.organizations ?? [])
    .filter((org) => typeof org?.id === "string")
    .map((org) => mergePart(org, stored.get(org.id)));
  const reach = toReach(login.reach);
  if (reach) cfg.login_reach = reach;
  const removed = toRemoved(login.removed);
  if (removed.length > 0) cfg.removed_organizations = removed;
  else delete cfg.removed_organizations;
  cfg.login_validated_at = nowSeconds;
  mirrorHome(cfg, login.default_organization_id ?? cfg.organization?.id);
};

/** Forget every organization key, on a refused session: the config can no longer authenticate. */
export const clearLoginKeys = (cfg: GovernanceConfig): void => {
  delete cfg.organizations;
  delete cfg.login_validated_at;
  delete cfg.cli_api_key;
  delete cfg.cli_api_key_scope;
};

/** A seat role as people read it; EXTERNAL is the Lite Member seat. */
export const roleLabel = (role: string | undefined): string => {
  if (!role) return "";
  const known: Record<string, string> = {
    ADMIN: "Admin",
    MEMBER: "Member",
    EXTERNAL: "Lite Member",
    DEVELOPER: "Developer",
    OWNER: "Owner",
  };
  return known[role.toUpperCase()] ?? role.charAt(0).toUpperCase() + role.slice(1).toLowerCase();
};
