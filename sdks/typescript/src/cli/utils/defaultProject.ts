/**
 * The default project of a multi-organization login: the list `langwatch switch` and the question
 * after login offer (only what the login reaches), and saving the pick.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import chalk from "chalk";
import prompts from "prompts";

import type { GovernanceConfig } from "./governance/config";
import { organizationLabel } from "./governance/login-organizations";
import {
  indexedProjects,
  type LocatedProject,
  projectLabel,
  projectReference,
} from "./loginTarget";

/** One row of the picker: what it shows and the `org/project` reference it saves. */
export interface ProjectChoice {
  title: string;
  value: string;
}

/** Asks the person to pick one row; undefined when they cancel. */
export type PickProject = (args: {
  message: string;
  choices: ProjectChoice[];
  initial: number;
}) => Promise<string | undefined>;

/** The terminal picker: type to filter, Enter to pick. */
export const promptPickProject: PickProject = async ({ message, choices, initial }) => {
  const answer = await prompts({
    type: "autocomplete",
    name: "pick",
    message,
    choices,
    initial,
    suggest: async (input: string, rows: prompts.Choice[]) =>
      rows.filter((row) => row.title.toLowerCase().includes(input.toLowerCase())),
  });
  return typeof answer.pick === "string" ? answer.pick : undefined;
};

const isPersonal = ({ organization, project }: LocatedProject): boolean =>
  organization.personal_project?.id === project.id;

const isDefault = (cfg: GovernanceConfig, { project }: LocatedProject): boolean =>
  cfg.default_project?.id === project.id;

/** Every project the login reaches, as picker rows, marking the default and personal ones. */
export const projectChoices = (cfg: GovernanceConfig): ProjectChoice[] =>
  indexedProjects(cfg).map((located) => {
    const marks = [
      isDefault(cfg, located) ? "current" : undefined,
      isPersonal(located) ? "personal" : undefined,
    ].filter(Boolean);
    const suffix = marks.length > 0 ? chalk.gray(` (${marks.join(", ")})`) : "";
    return { title: `${projectLabel(located)}${suffix}`, value: projectReference(located) };
  });

/** Saves `located` as the default project, and its organization as the default organization. */
export const setDefaultProject = (cfg: GovernanceConfig, located: LocatedProject): void => {
  cfg.default_project = { id: located.project.id, organization_id: located.organization.id };
  cfg.default_organization = { id: located.organization.id };
};

/** What the login was approved to reach, for the line under "Logged in as". */
export const reachSummary = (cfg: GovernanceConfig): string => {
  const names = (cfg.organizations ?? []).map(organizationLabel).join(", ");
  if (cfg.login_reach?.kind === "projects") {
    const projects = indexedProjects(cfg).map(projectReference);
    return `Reaches ${projects.length} project${projects.length === 1 ? "" : "s"}: ${projects.join(", ")}`;
  }
  if (cfg.login_reach?.kind === "organizations") return `Reaches ${names}`;
  return `Reaches all your organizations: ${names}`;
};

export type DefaultQuestionOutcome =
  | "kept"
  | "single"
  | "none"
  | "skipped"
  | "picked"
  | "cancelled";

/**
 * After a login (project index already listed): when it reaches more than one project and has no
 * default, ask once. Without a terminal nothing is asked and nothing is saved.
 */
export const askDefaultProjectAfterLogin = async ({
  cfg,
  isInteractive,
  pick = promptPickProject,
}: {
  cfg: GovernanceConfig;
  isInteractive: boolean;
  pick?: PickProject;
}): Promise<DefaultQuestionOutcome> => {
  const reached = indexedProjects(cfg);
  if (cfg.default_project) return "kept";
  if (reached.length === 0) return "none";
  if (reached.length === 1) return "single";
  if (!isInteractive) return "skipped";
  const choice = await pick({
    message: `Pick a default project ${chalk.gray("(langwatch switch changes it later)")}`,
    choices: projectChoices(cfg),
    initial: 0,
  });
  const located = reached.find((candidate) => projectReference(candidate) === choice);
  if (!located) return "cancelled";
  setDefaultProject(cfg, located);
  console.log(`${chalk.green("✓")} Default project: ${chalk.bold(projectLabel(located))}`);
  return "picked";
};
