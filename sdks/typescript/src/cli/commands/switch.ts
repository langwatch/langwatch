/**
 * `langwatch switch`: the default project or organization of a multi-organization login, picked
 * from what the login reaches. With an argument it needs no terminal, so agents can use it.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import chalk from "chalk";

import {
  type PickProject,
  projectChoices,
  promptPickProject,
  setDefaultProject,
} from "@/cli/utils/defaultProject";
import { commandAuthError, commandValidationError } from "@/cli/utils/errorOutput";
import {
  type GovernanceConfig,
  isLoggedIn,
  loadConfig,
  saveConfig,
} from "@/cli/utils/governance/config";
import {
  isMultiOrganizationLogin,
  organizationLabel,
} from "@/cli/utils/governance/login-organizations";
import {
  findOrganization,
  indexedProjects,
  type ListOrganizationProjects,
  listProjectsWithKey,
  locateProject,
  LoginTargetError,
  matchOrganization,
  projectLabel,
  projectReference,
  refreshProjectIndex,
} from "@/cli/utils/loginTarget";
import { reportLoginTargetError } from "@/cli/utils/loginTargetReport";
import type { CommandResult } from "@/cli/utils/output";

export interface SwitchOptions {
  project?: string;
  org?: string;
  clear?: boolean;
}

export interface SwitchDeps {
  listProjects?: ListOrganizationProjects;
  pick?: PickProject;
  isInteractive?: boolean;
}

const done = (line: string, extra: string[], data: Record<string, unknown>): CommandResult => ({
  data,
  table: () => {
    console.log(`${chalk.green("✓")} ${line}`);
    for (const row of extra) console.log(row);
  },
});

const loadMultiOrganizationLogin = (): GovernanceConfig => {
  const cfg = loadConfig();
  if (!isLoggedIn(cfg)) {
    const message = "Not logged in. Run `langwatch login` first.";
    throw Object.assign(new Error(message), commandAuthError(message));
  }
  if (!isMultiOrganizationLogin(cfg)) {
    const message =
      "This login reaches one organization, so there is nothing to switch. Run `langwatch login` to reach every organization you belong to.";
    throw Object.assign(new Error(message), commandValidationError(message));
  }
  return cfg;
};

const switchOrganization = async ({
  cfg,
  wanted,
  listProjects,
}: {
  cfg: GovernanceConfig;
  wanted: string;
  listProjects: ListOrganizationProjects;
}): Promise<CommandResult> => {
  const organization = findOrganization(cfg, wanted);
  await refreshProjectIndex({ cfg, listProjects, only: (org) => org.id === organization.id });
  cfg.default_organization = { id: organization.id };
  if (cfg.default_project?.organization_id !== organization.id) delete cfg.default_project;
  saveConfig(cfg);
  const inOrg = indexedProjects(cfg).filter(
    (located) => located.organization.id === organization.id,
  );
  const name = organizationLabel(organization);
  const extra =
    inOrg.length > 1 && !cfg.default_project
      ? [
          `  ${name} has ${inOrg.length} projects you can open, so pick one when a command needs a project:`,
          `    langwatch switch ${projectReference(inOrg[0]!)}`,
        ]
      : [];
  return done(`Default organization: ${chalk.bold(name)}`, extra, {
    default_organization: { id: organization.id, slug: organization.slug, name: organization.name },
  });
};

const switchProject = async ({
  cfg,
  selector,
  listProjects,
}: {
  cfg: GovernanceConfig;
  selector: string;
  listProjects: ListOrganizationProjects;
}): Promise<CommandResult> => {
  const located = await locateProject({ cfg, selector, listProjects });
  setDefaultProject(cfg, located);
  saveConfig(cfg);
  return done(`Default project: ${chalk.bold(projectLabel(located))}`, [], {
    default_project: {
      id: located.project.id,
      slug: located.project.slug,
      organization: { id: located.organization.id, slug: located.organization.slug },
    },
  });
};

/** A bare name is a project first; when no project matches, an organization, as `--org` takes it. */
const switchProjectOrOrganization = async ({
  cfg,
  selector,
  listProjects,
}: {
  cfg: GovernanceConfig;
  selector: string;
  listProjects: ListOrganizationProjects;
}): Promise<CommandResult> => {
  try {
    return await switchProject({ cfg, selector, listProjects });
  } catch (err) {
    const isBare = !selector.includes("/");
    const noProject = err instanceof LoginTargetError && err.code === "project_not_accessible";
    if (isBare && noProject && matchOrganization(cfg, selector)) {
      return switchOrganization({ cfg, wanted: selector, listProjects });
    }
    throw err;
  }
};

const pickInteractively = async ({
  cfg,
  listProjects,
  pick,
  isInteractive,
}: {
  cfg: GovernanceConfig;
  listProjects: ListOrganizationProjects;
  pick: PickProject;
  isInteractive: boolean;
}): Promise<CommandResult | undefined> => {
  if (!isInteractive) {
    const message =
      "langwatch switch needs a terminal to pick from a list. Name the project instead: langwatch switch <org/project>";
    throw Object.assign(new Error(message), commandValidationError(message));
  }
  await refreshProjectIndex({ cfg, listProjects });
  saveConfig(cfg);
  const choices = projectChoices(cfg);
  const pinned = indexedProjects(cfg).find(({ project }) => project.id === cfg.default_project?.id);
  const current = pinned ? choices.findIndex((row) => row.value === projectReference(pinned)) : -1;
  const choice = await pick({
    message: `Default project ${chalk.gray("(type to filter)")}`,
    choices,
    initial: Math.max(0, current),
  });
  if (!choice) return undefined;
  return switchProject({ cfg, selector: choice, listProjects });
};

/** `langwatch switch [org/project] [--org <slug>] [--clear]`. */
export const switchCommand = async (
  options: SwitchOptions,
  deps: SwitchDeps = {},
): Promise<CommandResult | undefined> => {
  const cfg = loadMultiOrganizationLogin();
  const listProjects = deps.listProjects ?? listProjectsWithKey(cfg.control_plane_url);
  try {
    if (options.clear) {
      delete cfg.default_project;
      delete cfg.default_organization;
      saveConfig(cfg);
      return done("No default. Commands that need a project ask for --project.", [], {
        default_project: null,
        default_organization: null,
      });
    }
    if (options.project?.trim()) {
      return await switchProjectOrOrganization({
        cfg,
        selector: options.project.trim(),
        listProjects,
      });
    }
    if (options.org?.trim()) {
      return await switchOrganization({ cfg, wanted: options.org.trim(), listProjects });
    }
    return await pickInteractively({
      cfg,
      listProjects,
      pick: deps.pick ?? promptPickProject,
      isInteractive:
        deps.isInteractive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true),
    });
  } catch (err) {
    if (err instanceof LoginTargetError) reportLoginTargetError(err);
    throw err;
  }
};
