/** The evaluator engine move over the memory twin, shared by its unit suites. */
import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type { EvaluatorConfig, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi, FeatureFlagState } from "@langwatch/feature-flag-contract";
import {
  type DecisionModelResolution,
  EvaluatorConfigError,
  type ModelProviderApi,
  type ModelProviderExecution,
  ModelNotConfiguredError,
} from "@langwatch/model-provider-contract";
import { type ProjectApi, ProjectNotFoundError } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { executionProviders } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";
import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import { EvaluatorEngineMoveService } from "../evaluator-engine-move.service.ts";

export const projectId = "project-1";
export const organizationId = "organization-1";
export const PROJECT_MODEL = "openai/gpt-6-luna";

/** One move service over the memory twin, with the install answers a test may change. */
export function setup({
  isSaas = false,
  flag = "off",
  projectIds = [projectId],
  archivedProjectIds = [],
  piiAccess = { kind: "available" },
  decisionModels = [],
  column = { kind: "langwatch" },
  azureSafety = false,
  isOpenAiKeySet = false,
  projectModel = PROJECT_MODEL,
  projectModelRuns = true,
  callable = [],
  providers = {},
}: {
  isSaas?: boolean;
  flag?: FeatureFlagState | ((projectId: string) => FeatureFlagState);
  projectIds?: string[];
  /** Projects whose model reads are refused, as the model provider refuses an archived one. */
  archivedProjectIds?: string[];
  /** Whether a project may run the PII model, or a read that fails. */
  piiAccess?: PiiEvaluationAccess | Error;
  /** The decision models a project can pick, the hosted ones first. */
  decisionModels?: string[];
  /** What the project's Instant Evals run on. */
  column?: DecisionModelResolution;
  /** Whether the projects have their Azure Safety keys. */
  azureSafety?: boolean;
  isOpenAiKeySet?: boolean;
  /** The project's normal evaluator model, or null where it has none. */
  projectModel?: string | null;
  /** Whether a provider that is on can run that model. */
  projectModelRuns?: boolean;
  /** The other models the project's providers run. */
  callable?: string[];
  /** The project's provider rows besides its Azure Safety one. */
  providers?: Record<string, ModelProviderExecution>;
} = {}) {
  const repository = MemoryEvaluatorRepository.create();
  const install: {
    piiAccess: PiiEvaluationAccess | Error;
    projectModel: string | null;
    projectModelRuns: boolean;
  } = { piiAccess, projectModel, projectModelRuns };
  const service = EvaluatorEngineMoveService.create({
    repository,
    privacy: createApiFixture<DataPrivacyApi>({
      getPiiEvaluationAccess: async () => {
        if (install.piiAccess instanceof Error) throw install.piiAccess;
        return install.piiAccess;
      },
    }),
    models: createApiFixture<ModelProviderApi>({
      resolveDecisionModel: async ({ projectId: askedFor }) => {
        if (archivedProjectIds.includes(askedFor)) throw new ProjectNotFoundError();
        return column;
      },
      listDecisionModelsForProject: async () =>
        decisionModels.map((value) => ({ value, label: value })),
      getExecutionProviders: async ({ projectId: askedFor }) => {
        if (archivedProjectIds.includes(askedFor)) throw new ProjectNotFoundError();
        return { ...providers, ...executionProviders({ azureSafety }) };
      },
      resolveModelForFeature: async ({ projectId: askedFor, featureKey }) => {
        const role = "DEFAULT" as const;
        const displayName = "New evaluator model";
        if (install.projectModel === null) {
          throw new ModelNotConfiguredError({
            featureKey,
            role,
            featureDisplayName: displayName,
            projectId: askedFor,
          });
        }
        return {
          model: install.projectModel,
          source: "role_default",
          scope: "project",
          feature: { key: featureKey, role, displayName, description: "" },
        };
      },
      assertEvaluatorModelEnabled: async ({ model }) => {
        const isNormalServed = model === install.projectModel && install.projectModelRuns;
        if (isNormalServed || callable.includes(model)) return;
        throw new EvaluatorConfigError(`Provider ${model.split("/")[0]} is not enabled`);
      },
    }),
    projects: createApiFixture<ProjectApi>({
      findLiveNonGovernanceIdsByOrganization: async ({ includeArchived }) =>
        includeArchived ? [...projectIds, ...archivedProjectIds] : projectIds,
    }),
    flags: createApiFixture<FeatureFlagApi>({
      resolveEnabledState: async (_flag, target) =>
        typeof flag === "function" ? flag(target.kind === "project" ? target.projectId : "") : flag,
    }),
    isSaas,
    isOpenAiKeySet,
  });
  const create = ({
    id,
    config,
    type = "evaluator",
    engine,
    project = projectId,
  }: {
    id: string;
    config: EvaluatorConfig;
    type?: "evaluator" | "code" | "workflow";
    engine?: EvaluatorEngine;
    project?: string;
  }) =>
    repository.create({
      id,
      projectId: project,
      name: id,
      type,
      config,
      ...(engine ? { engine } : {}),
    });
  return { repository, service, create, install };
}

export const judge = (evaluatorType: string, model = "openai/gpt-6-luna") => ({
  evaluatorType,
  settings: { model, prompt: "Is it polite?" },
});
