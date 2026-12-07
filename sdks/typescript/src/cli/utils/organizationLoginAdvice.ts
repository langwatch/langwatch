/**
 * What an API refusal means when the request carried one organization's key of a
 * multi-organization login: removed or revoked there, a lower role, or a login narrowed to
 * projects. Points at an admin when a new login cannot help. Contract section 8.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import type { LangWatchHandledErrorShape } from "@langwatch/handled-error/langwatch-handled-error";

import { scopedApiKey, scopedOrganization } from "@/internal/credentialContext";

import {
  type GovernanceConfig,
  type LoginOrganization,
  loadConfig,
  saveConfig,
} from "./governance/config";
import { organizationLabel, roleLabel } from "./governance/login-organizations";
import { removedOrganizationError } from "./loginTarget";

const PERMISSION_REFUSAL_CODES = new Set([
  "forbidden",
  "insufficient_permissions",
  "permission_denied",
  "api_key_permission_denied",
]);

/** Permissions a login without --management never carries; the re-login hint covers those. */
const MANAGEMENT_PERMISSIONS = new Set(["organization:manage", "team:manage"]);

const readConfig = (): GovernanceConfig | undefined => {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
};

/** The organization whose login key this request carried, when it did. */
const organizationOfRequest = (cfg: GovernanceConfig): LoginOrganization | undefined => {
  const target = scopedOrganization();
  if (!target) return undefined;
  const part = cfg.organizations?.find((org) => org.id === target.id);
  if (part) return part.cli_api_key === scopedApiKey() ? part : undefined;
  return { id: target.id, name: target.name, slug: target.slug };
};

const withoutLoginAgain = (suggestions: string[] | undefined): string[] =>
  (suggestions ?? []).filter((line) => !/langwatch login|log in again|re-authenticate/i.test(line));

/** A 401 on an organization's key: the reason when the login is known to have lost it there. */
const refusedKey = (
  domain: LangWatchHandledErrorShape,
  cfg: GovernanceConfig,
  org: LoginOrganization,
): LangWatchHandledErrorShape => {
  const removed = cfg.removed_organizations?.find((gone) => gone.id === org.id);
  if (removed) {
    const explained = removedOrganizationError({ cfg, removed });
    return {
      ...domain,
      code: explained.code,
      message: explained.message,
      suggestions: explained.lines.filter((line) => line.trim() !== ""),
    };
  }
  // The next command refreshes the login first, which says whether it lost this organization.
  if (cfg.login_validated_at) {
    cfg.login_validated_at = 0;
    try {
      saveConfig(cfg);
    } catch {
      void 0;
    }
  }
  const name = organizationLabel(org);
  return {
    ...domain,
    suggestions: [
      `LangWatch refused this login's key for ${name}. Run the command again: the CLI checks the login first and says why if it lost ${name}.`,
    ],
  };
};

/** A 403 on an organization's key: the person's role there decides, so an admin is the way out. */
const refusedByRole = (
  domain: LangWatchHandledErrorShape,
  cfg: GovernanceConfig,
  org: LoginOrganization,
  permission: string | undefined,
): LangWatchHandledErrorShape => {
  const name = organizationLabel(org);
  const what = permission ? ` (${permission})` : "";
  if (cfg.login_reach?.kind === "projects" && org.cli_api_key_scope?.kind === "projects") {
    return {
      ...domain,
      message: `this login reaches only some projects, so it can't do this at organization level${what}.`,
      suggestions: [
        "A login for whole organizations can: run `langwatch login` and keep the organization ticked.",
      ],
    };
  }
  const heldRole = typeof domain.meta.role === "string" ? domain.meta.role : org.role;
  const role = heldRole ? roleLabel(heldRole) : undefined;
  return {
    ...domain,
    message: `your role in ${name} can't do this${what}.`,
    suggestions: [
      ...(role ? [`Your role there is ${role}.`] : []),
      `Ask a ${name} admin.`,
      ...withoutLoginAgain(domain.suggestions).filter((line) => !/admin/i.test(line)),
    ],
  };
};

/** The refusal reworded for a multi-organization login's key; any other credential's as it was. */
export const withOrganizationLoginAdvice = (
  domain: LangWatchHandledErrorShape,
): LangWatchHandledErrorShape => {
  if (domain.httpStatus !== 401 && domain.httpStatus !== 403) return domain;
  const cfg = readConfig();
  if (!cfg) return domain;
  const org = organizationOfRequest(cfg);
  if (!org) return domain;
  if (domain.httpStatus === 401) return refusedKey(domain, cfg, org);
  if (!PERMISSION_REFUSAL_CODES.has(domain.code)) return domain;
  const permission =
    typeof domain.meta.permission === "string" ? domain.meta.permission : undefined;
  if (permission && MANAGEMENT_PERMISSIONS.has(permission)) {
    if (!org.cli_api_key_scope?.permissions?.includes(permission)) return domain;
  }
  return refusedByRole(domain, cfg, org, permission);
};
