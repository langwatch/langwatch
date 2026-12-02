/**
 * The Background of cli-login-organizations.feature as a stored login: Admin in LangWatch, Admin
 * of Rogerio Chaves Personal and Member in ACME, seven projects in all, one key per organization.
 * gitleaks:allow — test fixture keys only (not real secrets)
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { GovernanceConfig, IndexedProject, LoginOrganization } from "../governance/config";
import type { ListOrganizationProjects } from "../loginTarget";

export const KEYS = {
  langwatch: "sk-lw-lwLookup01_langwatchsecret",
  personal: "sk-lw-rpLookup01_personalsecret",
  acme: "sk-lw-acLookup01_acmesecret",
} as const;

const project = (id: string, slug: string): IndexedProject => ({ id, slug, name: slug });

export const PROJECTS = {
  langwatchApp: project("proj_lw_app", "langwatch-app"),
  langy: project("proj_lw_langy", "langy"),
  evalsBench: project("proj_lw_evals", "evals-bench"),
  langwatchRogerio: project("proj_lw_rogerio", "rogerio"),
  codingAgents: project("proj_rp_coding", "coding-agents"),
  supportAgent: project("proj_ac_support", "support-agent"),
  acmeRogerio: project("proj_ac_rogerio", "rogerio"),
} as const;

export const LANGWATCH: LoginOrganization = {
  id: "org_lw",
  name: "LangWatch",
  slug: "langwatch",
  role: "ADMIN",
  cli_api_key: KEYS.langwatch,
  cli_api_key_scope: { kind: "organization", project_ids: [], permissions: ["traces:view"] },
  personal_project: PROJECTS.langwatchRogerio,
  projects: [PROJECTS.langwatchApp, PROJECTS.langy, PROJECTS.evalsBench, PROJECTS.langwatchRogerio],
};

export const PERSONAL: LoginOrganization = {
  id: "org_rp",
  name: "Rogerio Chaves Personal",
  slug: "rogerio-personal",
  role: "ADMIN",
  cli_api_key: KEYS.personal,
  cli_api_key_scope: { kind: "organization", project_ids: [] },
  projects: [PROJECTS.codingAgents],
};

export const ACME: LoginOrganization = {
  id: "org_ac",
  name: "ACME",
  slug: "acme",
  role: "MEMBER",
  cli_api_key: KEYS.acme,
  cli_api_key_scope: { kind: "organization", project_ids: [] },
  projects: [PROJECTS.supportAgent, PROJECTS.acmeRogerio],
};

/** A logged-in multi-organization login; `organizations` defaults to all three. */
export const multiOrgConfig = (extra: Partial<GovernanceConfig> = {}): GovernanceConfig => {
  const organizations = (extra.organizations ?? [LANGWATCH, PERSONAL, ACME]).map((org) => ({
    ...org,
    ...(org.projects ? { projects: [...org.projects] } : {}),
  }));
  const home = organizations[0]!;
  return {
    gateway_url: "https://gateway.langwatch.ai",
    control_plane_url: "https://app.langwatch.ai",
    access_token: "lw_at_test",
    refresh_token: "lw_rt_test",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: "user_rogerio", email: "rogerio@langwatch.ai", name: "Rogerio" },
    organization: { id: home.id, slug: home.slug, name: home.name },
    cli_api_key: home.cli_api_key,
    login_reach: { kind: "all" },
    login_device: "box",
    login_approved_at: Date.UTC(2026, 11, 2) / 1000,
    login_validated_at: Math.floor(Date.now() / 1000),
    ...extra,
    organizations,
  };
};

/** A lister that answers from the fixture's projects and counts its calls. */
export const fixtureLister = (
  byOrg: Record<string, IndexedProject[]> = {
    [LANGWATCH.id]: LANGWATCH.projects!,
    [PERSONAL.id]: PERSONAL.projects!,
    [ACME.id]: ACME.projects!,
  },
): ListOrganizationProjects & { calls: string[] } => {
  const calls: string[] = [];
  const list = (async (org: LoginOrganization) => {
    calls.push(org.id);
    return byOrg[org.id] ?? [];
  }) as ListOrganizationProjects & { calls: string[] };
  list.calls = calls;
  return list;
};

/** Points LANGWATCH_CLI_CONFIG at a fresh temporary file; returns the path and a cleanup. */
export const useTempConfig = (): { file: string; cleanup: () => void } => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-multi-org-"));
  const file = path.join(dir, "config.json");
  const previous = process.env.LANGWATCH_CLI_CONFIG;
  process.env.LANGWATCH_CLI_CONFIG = file;
  return {
    file,
    cleanup: () => {
      if (previous === undefined) delete process.env.LANGWATCH_CLI_CONFIG;
      else process.env.LANGWATCH_CLI_CONFIG = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};
