import { agentSchema, type Agent, type AgentServerConfig } from "@langwatch/agent-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, toDate } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import type {
  StudioClientEvent,
  WorkflowApi,
  WorkflowRunAnswer,
} from "@langwatch/workflow-contract";

import { MemoryAgentChannels } from "../../channels/memory/memory.agent.channels.ts";
import type {
  RecordAgentArchivedCommandData,
  RecordAgentChangedCommandData,
} from "../../eventing/agent-lifecycle.commands.ts";
import type { AgentRepositories } from "../../repositories/agent.repositories.ts";
import { MemoryAgentRepositories } from "../../repositories/memory/memory.agent.repositories.ts";
import { AgentModule } from "../agent.app.ts";

export function agentFixture(overrides: Partial<Agent> = {}): Agent {
  return agentSchema.parse({
    id: "agent_test",
    projectId: "project_test",
    name: "Test agent",
    type: "signature",
    config: { prompt: "Help the user" },
    workflowId: null,
    copiedFromAgentId: null,
    archivedAt: null,
    createdAt: toDate(Temporal.Instant.fromEpochMilliseconds(0)),
    updatedAt: toDate(Temporal.Instant.fromEpochMilliseconds(0)),
    ...overrides,
  });
}

/** Project secrets kept in memory, for agents whose typed tokens become secrets on save. */
export function secretStoreFixture(initial: Record<string, string> = {}) {
  const values: Record<string, string> = { ...initial };
  const rowOf = (input: { projectId: string; name: string }) => ({
    id: input.name,
    projectId: input.projectId,
    name: input.name,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    createdBy: { name: null },
    updatedBy: { name: null },
  });
  const secrets = createApiFixture<SecretApi>({
    getValuesByName: async ({ names }) =>
      Object.fromEntries(Object.entries(values).filter(([name]) => names.includes(name))),
    list: async ({ projectId }) => Object.keys(values).map((name) => rowOf({ projectId, name })),
    create: async (input) => {
      values[input.name] = input.value;

      return rowOf(input);
    },
  });

  return { secrets, values };
}

/** What the derive answers for blocks that take nothing after `input`. */
export const UNTYPED_DERIVE_OUTPUTS = {
  blocks: {},
  inputSchema: { type: "object", properties: {} },
  usedBy: [],
};

/**
 * A code runner that answers every derive with `outputs` (or `answer` whole) and records each run,
 * standing in for the sandbox, which no unit test reaches.
 */
export function codeRunnerFixture(
  reply: { outputs?: unknown; answer?: WorkflowRunAnswer | Error } = {},
) {
  const runs: { projectId: string; event: StudioClientEvent }[] = [];
  const codeRunner = createApiFixture<WorkflowApi>({
    executeStudioEventSync: async ({ projectId, event }) => {
      runs.push({ projectId, event });
      if (reply.answer instanceof Error) throw reply.answer;
      return (
        reply.answer ?? {
          status: "success",
          nodes: { connector_derive: { outputs: reply.outputs ?? UNTYPED_DERIVE_OUTPUTS } },
        }
      );
    },
  });
  return { codeRunner, runs };
}

export function createAgentAppFixture(
  options: {
    auditLog?: AuditLogApi;
    featureFlags?: FeatureFlagApi;
    permissions?: AuthzApi;
    projects?: ProjectApi;
    secrets?: SecretApi;
    users?: UserApi;
    repositories?: AgentRepositories;
    config?: AgentServerConfig;
    codeRunner?: WorkflowApi;
  } = {},
) {
  const repositories = options.repositories ?? MemoryAgentRepositories.create();
  const resources = new ResourceScope();
  const app = AgentModule.create({
    dependencies: {
      auditLog: options.auditLog ?? createApiFixture<AuditLogApi>(),
      featureFlags: options.featureFlags ?? createApiFixture<FeatureFlagApi>(),
      permissions: options.permissions ?? createApiFixture<AuthzApi>(),
      projects: options.projects ?? createApiFixture<ProjectApi>(),
      secrets: options.secrets ?? secretStoreFixture().secrets,
      users: options.users ?? createApiFixture<UserApi>(),
    },
    config: options.config ?? {
      replicaCount: 1,
      relayMaxPayloadMb: void 0,
      publicBaseUrl: "https://langwatch.test",
    },
    resources,
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    repositories,
    channels: MemoryAgentChannels.create({
      bound: { codeRunner: options.codeRunner ?? codeRunnerFixture().codeRunner },
    }),
  });
  const archivedFacts: RecordAgentArchivedCommandData[] = [];
  const changedFacts: RecordAgentChangedCommandData[] = [];
  const sender = <Payload>(facts: Payload[]) => ({
    send: async (payload: Payload) => {
      facts.push(payload);
    },
    sendBatch: async () => {},
    close: async () => {},
    waitUntilReady: async () => {},
  });
  app.connectLifecycleCommands({
    recordAgentArchived: sender(archivedFacts),
    recordAgentChanged: sender(changedFacts),
  });

  return { app, repositories, resources, archivedFacts, changedFacts };
}
