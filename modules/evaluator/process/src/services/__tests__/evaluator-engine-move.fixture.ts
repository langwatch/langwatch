/** The evaluator engine move over the memory twin, shared by its unit suites. */
import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type { EvaluatorConfig, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi, FeatureFlagState } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { DecisionModelResolution, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import { MemoryUpgradeHistoryRepository } from "../../repositories/memory/memory.upgrade-history.repository.ts";
import { EvaluatorEngineMoveService } from "../evaluator-engine-move.service.ts";

export const projectId = "project-1";
export const organizationId = "organization-1";
export const OWN_MODEL = "fireworks/decisions:rune";

/** One move service over the memory twin, with the install answers a test may change. */
export function setup({
  isSaas = false,
  flag = "off",
  decision = { kind: "langwatch" },
  listed = 1,
  projectIds = [projectId],
  oldestSupportedRelease = "3.29.0",
  releases = [],
  piiAccess = { kind: "available" },
  classifierConfigured = true,
}: {
  isSaas?: boolean;
  flag?: FeatureFlagState | ((projectId: string) => FeatureFlagState);
  decision?: DecisionModelResolution;
  listed?: number;
  projectIds?: string[];
  oldestSupportedRelease?: string;
  /** The ledger's succeeded releases, newest first, or an error when it cannot be read. */
  releases?: readonly string[] | Error;
  piiAccess?: PiiEvaluationAccess;
  classifierConfigured?: boolean;
} = {}) {
  const repository = MemoryEvaluatorRepository.create();
  const history = MemoryUpgradeHistoryRepository.create({ releases });
  const install = { piiAccess, classifierConfigured };
  const service = EvaluatorEngineMoveService.create({
    repository,
    upgradeHistory: history,
    privacy: createApiFixture<DataPrivacyApi>({
      getPiiEvaluationAccess: async () => install.piiAccess,
    }),
    instantJudge: createApiFixture<InstantEvalJudgeApi>({
      isClassifierConfigured: async () => install.classifierConfigured,
    }),
    modelProviders: createApiFixture<ModelProviderApi>({
      listDecisionModelsForProject: async () => Array.from({ length: listed }, () => ({}) as never),
      resolveDecisionModel: async () => decision,
    }),
    projects: createApiFixture<ProjectApi>({ listIdsByOrganization: async () => projectIds }),
    flags: createApiFixture<FeatureFlagApi>({
      resolveEnabledState: async (_flag, target) =>
        typeof flag === "function" ? flag(target.kind === "project" ? target.projectId : "") : flag,
    }),
    isSaas,
    oldestSupportedRelease: () => oldestSupportedRelease,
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
  return { repository, service, create, history, install };
}

export const judge = (evaluatorType: string, model = "openai/gpt-6-luna") => ({
  evaluatorType,
  settings: { model, prompt: "Is it polite?" },
});
