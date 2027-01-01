/**
 * The workflows of a project whose running version calls a model that stops within the notice.
 * Spec: modules/model-provider/specs/saved-model-notice.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowDsl } from "@langwatch/workflow-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpWorkflowChannels } from "../../channels/http/http.workflow.channels.ts";
import { MemoryWorkflowRepositories } from "../../repositories/memory/memory.workflow.repositories.ts";
import { WorkflowModule } from "../workflow.app.ts";

const projectId = "project_1";
/** OpenAI shut it down on 11 December 2026. */
const model = "openai/o3";

const nodeOn = (llm: string): WorkflowDsl["nodes"][number] => ({
  id: "answer",
  type: "signature",
  position: { x: 0, y: 0 },
  data: { name: "Answer", parameters: [{ identifier: "llm", type: "llm", value: { model: llm } }] },
});

async function appWithWorkflowOn(llm: string) {
  const repositories = MemoryWorkflowRepositories.create();
  await repositories.workflows.createWorkflow({
    id: "workflow_1",
    projectId,
    name: "Triage",
    icon: null,
    description: null,
  });
  await repositories.workflows.createVersion({
    id: "version_1",
    workflowId: "workflow_1",
    projectId,
    parentId: null,
    version: "1",
    autoSaved: false,
    commitMessage: "first",
    authorId: "author_1",
    dsl: { name: "Triage", version: "1", nodes: [nodeOn(llm)], edges: [] } as WorkflowDsl,
  });
  await repositories.workflows.setVersionPointers({
    id: "workflow_1",
    projectId,
    latestVersionId: "version_1",
    currentVersionId: "version_1",
  });
  const config = {
    nlpServiceUrl: void 0,
    stagingThresholdBytes: void 0,
    stagingTtlSeconds: 600,
    relayTurnCeilingMs: void 0,
    publicBaseUrl: void 0,
    nlpCodeBlockTimeoutSeconds: void 0,
    isSaas: false,
    blockLocalHttpCalls: false,
    allowedProxyHosts: [],
    deploymentEnvironment: "local",
    privateEndpointsVerifyKey: void 0,
  };
  const secrets = new ScopedSecrets(async (_handle, build) => build(undefined));
  return WorkflowModule.create({
    dependencies: {
      modelProviders: createApiFixture<ModelProviderApi>({}, "ModelProviderApi"),
      agents: createApiFixture<AgentApi>({}, "AgentApi"),
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      apiKeys: createApiFixture<ApiKeyApi>({}, "ApiKeyApi"),
      datasets: createApiFixture<DatasetApi>({}, "DatasetApi"),
      secrets: createApiFixture<SecretApi>({}, "SecretApi"),
    },
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets,
    channels: await HttpWorkflowChannels.create({
      config,
      secrets,
      bound: {
        spend: createApiFixture<GatewayApi>(),
        evaluators: createApiFixture<EvaluatorApi>(),
      },
    }),
    repositories,
  });
}

describe("findShuttingDownModels", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "The workflows list learns of a model from 30 days before its day" */
  it.each([
    { day: "2026-11-10", when: "31 days before", found: [] },
    { day: "2026-11-11", when: "30 days before", found: [model] },
    { day: "2026-12-12", when: "after", found: [model] },
  ])("answers $found.length models $when the shutdown", async ({ day, found }) => {
    vi.setSystemTime(new Date(`${day}T12:00:00Z`));
    const app = await appWithWorkflowOn(model);

    await expect(app.findShuttingDownModels({ projectId })).resolves.toEqual(
      found.length === 0 ? [] : [{ workflowId: "workflow_1", models: found }],
    );
    await expect(app.findShuttingDownModels({ projectId: "project_2" })).resolves.toEqual([]);
  });
});
