/**
 * A publish asks evaluator first, whose evaluators run the version it publishes.
 * Spec: modules/workflow/specs/workflow-publish-impact.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import { type EvaluatorApi, EvaluatorGuardrailsStoppedError } from "@langwatch/evaluator-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowDsl } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryWorkflowChannels } from "../../channels/memory/memory.workflow.channels.ts";
import { MemoryWorkflowRepositories } from "../../repositories/memory/memory.workflow.repositories.ts";
import { WorkflowModule } from "../workflow.app.ts";

const projectId = "project_1";
const workflowId = "workflow_1";
const versionId = "version_1";

async function setup(
  evaluators: Partial<
    Pick<EvaluatorApi, "assertWorkflowPublishable" | "assertWorkflowUnpublishable">
  >,
) {
  const repositories = MemoryWorkflowRepositories.create();
  const { workflows } = repositories;
  const named = { name: "Judge", icon: null, description: null };
  await workflows.createWorkflow({ id: workflowId, projectId, ...named });
  await workflows.createVersion({
    id: versionId,
    workflowId,
    projectId,
    parentId: null,
    version: "1",
    autoSaved: false,
    commitMessage: "First",
    authorId: "author_1",
    dsl: {} as WorkflowDsl,
  });
  const channels = MemoryWorkflowChannels.create();
  const app = await WorkflowModule.create({
    dependencies: {
      modelProviders: createApiFixture<ModelProviderApi>({}, "ModelProviderApi"),
      agents: createApiFixture<AgentApi>({}, "AgentApi"),
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      apiKeys: createApiFixture<ApiKeyApi>({}, "ApiKeyApi"),
      datasets: createApiFixture<DatasetApi>({}, "DatasetApi"),
      secrets: createApiFixture<SecretApi>({}, "SecretApi"),
    },
    config: {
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
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    channels: {
      ...channels,
      evaluators: { ...channels.evaluators, ...evaluators },
    },
    repositories,
  });
  const publish = () => app.publish({ id: workflowId, projectId, versionId }, { id: "user_ada" });
  const publishedId = async () => (await app.getById({ id: workflowId, projectId })).publishedId;
  const unpublish = () => app.unpublish({ id: workflowId, projectId });
  return { publish, unpublish, publishedId };
}

describe("given a workflow version to publish", () => {
  /** @scenario "A publish that would stop a guardrail is refused and publishes nothing" */
  it("publishes nothing when evaluator refuses, and the version once it does not", async () => {
    const asked = vi.fn<EvaluatorApi["assertWorkflowPublishable"]>(async () => void 0);
    asked.mockRejectedValueOnce(
      new EvaluatorGuardrailsStoppedError({ workflowId, guardrails: ["Block refunds"] }),
    );
    const { publish, publishedId } = await setup({ assertWorkflowPublishable: asked });

    await expect(publish()).rejects.toMatchObject({
      code: "evaluator_guardrails_stopped",
      meta: { workflowId, guardrails: ["Block refunds"] },
    });
    expect(asked).toHaveBeenCalledWith({ projectId, workflowId, workflowVersionId: versionId });
    expect(await publishedId()).toBeNull();

    await publish();
    expect(await publishedId()).toBe(versionId);
  });
});

describe("given a published workflow", () => {
  /** @scenario "Unpublishing a workflow a guardrail runs is refused and it stays published" */
  it("stays published when evaluator refuses, and asks nothing once it is not", async () => {
    const asked = vi.fn<EvaluatorApi["assertWorkflowUnpublishable"]>(async () => void 0);
    const guardrails = ["Block refunds"];
    asked.mockRejectedValueOnce(
      new EvaluatorGuardrailsStoppedError({ workflowId, unpublishes: true, guardrails }),
    );
    const { publish, unpublish, publishedId } = await setup({ assertWorkflowUnpublishable: asked });
    await publish();

    await expect(unpublish()).rejects.toMatchObject({
      code: "evaluator_guardrails_stopped",
      meta: { workflowId, unpublishes: true, guardrails },
    });
    expect(asked).toHaveBeenCalledWith({ projectId, workflowId });
    expect(await publishedId()).toBe(versionId);

    await unpublish();
    expect(await publishedId()).toBeNull();
    asked.mockClear();
    await unpublish();
    expect(asked).not.toHaveBeenCalled();
  });
});
