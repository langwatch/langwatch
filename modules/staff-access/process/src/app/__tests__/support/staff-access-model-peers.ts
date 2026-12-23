/**
 * What is saved on GPT-5 (shut down 11 December 2026), GPT-5.4 nano (1 April 2027) and
 * GPT-5.4, which has no shutdown date, as the owning modules count it for models.shutdown_usage.
 */
const PROJECTS = { acme: "org_acme_project", globex: "org_globex_project" } as const;

const asked = <Row extends { model: string }>(rows: readonly Row[], models: readonly string[]) =>
  rows.filter((row) => models.includes(row.model));

/** Projects the owners still count rows for, though nothing in them runs. */
export const ARCHIVED_PROJECT = "org_archived_project";
const DELETED_PROJECT = "project_deleted";

/** The version an evaluator is pinned to; a later one is published on another model. */
const PINNED_VERSION = "workflow_version_pinned";

export const modelPeers = {
  pinnedVersions: async () => [PINNED_VERSION],
  evaluators: async ({ models }: { models: readonly string[] }) =>
    asked(
      [
        { model: "openai/gpt-5", projectId: PROJECTS.acme, evaluators: 2 },
        { model: "openai/gpt-5.4-nano", projectId: PROJECTS.acme, evaluators: 1 },
        { model: "openai/gpt-5.4-nano", projectId: PROJECTS.globex, evaluators: 3 },
        { model: "openai/gpt-5.4", projectId: PROJECTS.acme, evaluators: 9 },
        { model: "openai/gpt-5.4-nano", projectId: ARCHIVED_PROJECT, evaluators: 5 },
      ],
      models,
    ),
  monitors: async ({ models }: { models: readonly string[] }) =>
    asked([{ model: "openai/gpt-5.4-nano", projectId: PROJECTS.acme, monitors: 1 }], models),
  prompts: async ({ models }: { models: readonly string[] }) =>
    asked([{ model: "openai/gpt-5.4-nano", projectId: PROJECTS.globex, prompts: 4 }], models),
  workflows: async (input: { models: readonly string[]; pinnedVersionIds: readonly string[] }) =>
    asked(
      [
        { model: "openai/gpt-5", projectId: DELETED_PROJECT, workflows: 1 },
        { model: "openai/gpt-5", projectId: ARCHIVED_PROJECT, workflows: 1 },
        ...(input.pinnedVersionIds.includes(PINNED_VERSION)
          ? [{ model: "openai/gpt-5", projectId: PROJECTS.globex, workflows: 1 }]
          : []),
      ],
      input.models,
    ),
  defaults: async ({ models }: { models: readonly string[] }) =>
    asked([{ model: "openai/gpt-5.4-nano", organizationId: "org_initech", configs: 1 }], models),
};
