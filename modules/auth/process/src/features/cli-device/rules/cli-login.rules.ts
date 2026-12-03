/**
 * One CLI login across organizations: the parts it holds, one key per organization, and the
 * selection each part's key is minted with.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 * @see dev/docs/adr/212-one-cli-login-reaches-every-organization.md
 */

import {
  categorizablePermissions,
  isNeverOnCliKey,
  isOffByDefaultOnCliKey,
  type ApiKey,
  type CliKeyScopeSummary,
  type CliKeySelection,
} from "@langwatch/api-key-contract";
import type { CliLoginReach } from "@langwatch/auth-contract";

/** Why a login lost one organization. Only a new `langwatch login` brings that part back. */
export type CliLoginRemovalReason = "revoked" | "offboarded" | "expired";

/** An organization as the login names it to the CLI and the devices page. */
export type CliLoginOrganization = Readonly<{
  organization_id: string;
  organization_name: string;
  organization_slug: string;
}>;

/** What the approval stamps for one organization: the key's selection, minted at exchange. */
export type CliLoginPlannedPart = CliLoginOrganization & Readonly<{ selection: CliKeySelection }>;

/** One live organization of a login and the key it holds there. */
export type CliLoginPart = CliLoginOrganization & Readonly<{ api_key_id: string }>;

/** One organization the login lost, kept for the session's life so the CLI can say why. */
export type CliLoginRemoved = CliLoginOrganization &
  Readonly<{ reason: CliLoginRemovalReason; session_limit_days?: number }>;

/** The login a session carries across rotations. Absent on a login from before ADR-212. */
export type CliLogin = Readonly<{
  reach: CliLoginReach;
  /** Whether `langwatch login --management` asked for management access. */
  management: boolean;
  /** The device label every part's key is named after, so a later part is named the same. */
  device_label: string;
  parts: readonly CliLoginPart[];
  removed: readonly CliLoginRemoved[];
}>;

/** The permissions a CLI login key carries unless `--management` adds more. */
function cliLoginDefaultPermissions(): string[] {
  return categorizablePermissions().filter(
    (permission) => !isOffByDefaultOnCliKey(permission) && !isNeverOnCliKey(permission),
  );
}

/**
 * The selection of one part: the whole organization, or the listed projects of it. Management
 * rides only on a whole-organization part; the key never carries what a CLI key never may.
 */
export function cliLoginSelection({
  organizationId,
  projectIds,
  management,
}: {
  organizationId: string;
  projectIds?: readonly string[] | undefined;
  management: readonly string[];
}): CliKeySelection {
  if (projectIds !== undefined) {
    return {
      bindings: projectIds.map((scopeId) => ({ scopeType: "PROJECT" as const, scopeId })),
      permissions: cliLoginDefaultPermissions().toSorted(),
    };
  }
  const permissions = new Set([
    ...cliLoginDefaultPermissions(),
    ...management.filter((permission) => !isNeverOnCliKey(permission)),
  ]);
  return {
    bindings: [{ scopeType: "ORGANIZATION" as const, scopeId: organizationId }],
    permissions: [...permissions].toSorted(),
  };
}

/** A login key past its expiry counts as ended before the hourly sweep revokes it. */
export function hasLoginKeyRunOut({
  key,
  nowMs,
}: {
  key: Pick<ApiKey, "expiresAt">;
  nowMs: number;
}): boolean {
  return key.expiresAt !== null && key.expiresAt.getTime() <= nowMs;
}

/** Whether a reach takes in organizations the person joins after the approval. */
export function reachGrowsWithMemberships(reach: CliLoginReach): boolean {
  return reach.kind === "all";
}

/** Whether a login reaches a project: its organization is a part, a narrowed reach names it. */
export function loginReachesProject({
  login,
  organizationId,
  projectId,
}: {
  login: CliLogin;
  organizationId: string;
  projectId: string;
}): boolean {
  if (!login.parts.some((part) => part.organization_id === organizationId)) return false;
  return login.reach.kind !== "projects" || login.reach.project_ids.includes(projectId);
}

/** The organization part of a login entry, for the CLI's answer and the devices page. */
export function loginOrganizationOf(entry: CliLoginOrganization): Readonly<{
  id: string;
  name: string;
  slug: string;
}> {
  return {
    id: entry.organization_id,
    name: entry.organization_name,
    slug: entry.organization_slug,
  };
}

/** The home organization's key as the legacy one-organization answer fields carry it. */
export function homeKeyFields(
  homeKey: Readonly<{ token: string; scope: CliKeyScopeSummary }> | undefined,
): Readonly<{
  cli_api_key?: string;
  cli_api_key_scope?: Readonly<{
    kind: CliKeyScopeSummary["kind"];
    project_ids: string[];
    permissions: string[];
  }>;
}> {
  if (!homeKey) return {};
  return {
    cli_api_key: homeKey.token,
    cli_api_key_scope: {
      kind: homeKey.scope.kind,
      project_ids: homeKey.scope.projectIds,
      permissions: homeKey.scope.permissions,
    },
  };
}
