import { EventEmitter } from "node:events";

import type { AgentApi } from "@langwatch/agent-contract";
import {
  bindMiddlewareContext,
  createRestRuntime,
  projectRequestContext,
  UnauthorizedError,
} from "@langwatch/api/rest";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { ResourceOwnership } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { type SimulationService } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import {
  scenarioExecutorPeers,
  scenarioTestSecrets,
  scenarioVoicePeers,
  scenarioTestConfig,
} from "../../__tests__/support/scenario-app-setup.fixture.ts";
import {
  simulationRepositoryOver,
  simulationSendersOver,
} from "../../__tests__/support/simulation-service-fake.fixture.ts";
import { ScenarioModule, type ScenarioTabStore } from "../../app/scenario.app.ts";
import { MemoryScenarioChannels } from "../../channels/memory/memory.scenario.channels.ts";
import { MemoryScenarioRepositories } from "../../repositories/memory/memory.scenario.repositories.ts";

const UNCAPPED_PLAN: Plan = {
  planSource: "subscription",
  type: "LAUNCH",
  name: "Launch",
  free: false,
  maxMembers: 10,
  maxMembersLite: 10,
  maxMembersDeveloper: 0,
  maxMessagesPerMonth: 1_000_000,
  canPublish: true,
  prices: { USD: 0, EUR: 0 },
};

export const PROJECT_ID = "project_scenario_rest";
export const PROJECT_SLUG = "scenario-rest-project";
export const ORGANIZATION_ID = "organization_scenario_rest";

export async function createScenarioRestTestApp(
  options: {
    simulations?: Partial<SimulationService>;
    tabs?: Partial<ScenarioTabStore>;
    presence?: Partial<PresenceApi>;
    traces?: Partial<TraceApi>;
    plans?: Partial<EntitlementApi>;
    featureFlags?: Partial<FeatureFlagApi>;
    projects?: Partial<ProjectApi>;
    judges?: Partial<InstantEvalJudgeApi>;
    modelProviders?: Partial<ModelProviderApi>;
    /** Whether the install is LangWatch Cloud; absent, it is self-hosted. */
    isSaas?: boolean;
  } = {},
) {
  const simulations = options.simulations ?? {};

  const app = await ScenarioModule.create({
    channels: MemoryScenarioChannels.create(),
    repositories: {
      ...MemoryScenarioRepositories.create(),
      simulations: simulationRepositoryOver(simulations),
      ...(options.tabs
        ? { tabs: createApiFixture<ScenarioTabStore>(options.tabs, "Tab store") }
        : {}),
    },
    dependencies: {
      agents: createApiFixture<AgentApi>(),
      judges: createApiFixture<InstantEvalJudgeApi>(options.judges, "Instant Evals judge API"),
      evaluations: createApiFixture<EvaluationApi>(),
      users: createApiFixture<UserApi>(),
      projects: createApiFixture<ProjectApi>(
        { getOrganizationId: async () => ORGANIZATION_ID, ...options.projects },
        "Project API",
      ),
      plans: createApiFixture<EntitlementApi>(
        {
          assertWithinUsageLimit: async () => {},
          // A plan with no creation caps, so a create never counts here.
          getActivePlan: async () => UNCAPPED_PLAN,
          ...options.plans,
        },
        "Entitlement API",
      ),
      modelProviders: createApiFixture<ModelProviderApi>({
        checkModelsForSave: async () => [],
        ...options.modelProviders,
      }),
      presence: createApiFixture<PresenceApi>({
        getTenantEmitter: () => new EventEmitter(),
        cleanupTenantEmitter: () => {},
        ...options.presence,
      }),
      auditLog: createApiFixture<AuditLogApi>(),
      traces: createApiFixture<TraceApi>(options.traces, "Trace API"),
      retention: createApiFixture<DataRetentionApi>(),
      evaluators: createApiFixture<EvaluatorApi>(),
      ...scenarioExecutorPeers(),
      ...scenarioVoicePeers(),
      featureFlags: createApiFixture<FeatureFlagApi>(
        options.featureFlags ?? { isEnabled: async () => false },
        "Feature flag API",
      ),
    },
    resources: createApiFixture<ResourceOwnership>(),
    config: {
      ...scenarioTestConfig,
      publicBaseUrl: "https://app.langwatch.test",
      ...(options.isSaas === undefined ? {} : { isSaas: options.isSaas }),
    },
    secrets: scenarioTestSecrets,
  });

  app.connectSimulationCommands(simulationSendersOver(simulations));

  return { app };
}

export function createScenarioRestTestRuntime(
  options: {
    authenticated?: boolean;
    /**
     * Who the door names beyond "is there a request": defaults to a signed
     * in person. A legacy project key names none — pass `viewerUserId: null`
     * with an `actorId` that isn't a `User` row to exercise that case.
     */
    viewerUserId?: string | null;
    actorId?: string;
  } = {},
) {
  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        if (options.authenticated === false) {
          throw new UnauthorizedError("Unauthenticated");
        }

        return {
          actor: { type: "user" as const, id: "user_scenario_rest" },
          scope: { tier: "project" as const, id: PROJECT_ID },
        };
      },
    },
  });

  const projectContext = bindMiddlewareContext(projectRequestContext, () => ({
    projectSlug: PROJECT_SLUG,
    viewerUserId: options.viewerUserId === undefined ? "user_scenario_rest" : options.viewerUserId,
    actorId: options.actorId ?? "user_scenario_rest",
  }));

  return { runtime, projectContext };
}
