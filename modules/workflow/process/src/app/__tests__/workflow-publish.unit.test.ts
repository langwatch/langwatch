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
const nextVersionId = "version_2";

async function setup(
  evaluators: Partial<
    Pick<EvaluatorApi, "assertWorkflowPublishable" | "assertWorkflowUnpublishable">
  >,
) {
  const repositories = MemoryWorkflowRepositories.create();
  const { workflows } = repositories;
  const named = { name: "Judge", icon: null, description: null };
  await workflows.createWorkflow({ id: workflowId, projectId, ...named });
  for (const id of [versionId, nextVersionId]) {
    await workflows.createVersion({
      id,
      workflowId,
      projectId,
      parentId: null,
      version: id,
      autoSaved: false,
      commitMessage: id,
      authorId: "author_1",
      dsl: {} as WorkflowDsl,
    });
  }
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
  const publish = (version = versionId) =>
    app.publish({ id: workflowId, projectId, versionId: version }, { id: "user_ada" });
  const publishedId = async () => (await app.getById({ id: workflowId, projectId })).publishedId;
  const unpublish = () => app.unpublish({ id: workflowId, projectId });
  const updated = vi.spyOn(workflows, "updateWorkflow");
  return { publish, unpublish, publishedId, updated, repositories };
}

describe("given a workflow version to publish", () => {
  /** @scenario "A publish that would stop a guardrail is refused and publishes nothing" */
  it("publishes nothing when evaluator refuses, and the version once it does not", async () => {
    const asked = vi.fn<EvaluatorApi["assertWorkflowPublishable"]>(async () => void 0);
    asked.mockRejectedValueOnce(
      new EvaluatorGuardrailsStoppedError({ workflowId, guardrails: ["Block refunds"] }),
    );
    const { publish, publishedId } = await setup({ assertWorkflowPublishable: asked });
    await publish();
    expect(asked).not.toHaveBeenCalled();

    await expect(publish(nextVersionId)).rejects.toMatchObject({
      code: "evaluator_guardrails_stopped",
      meta: { workflowId, guardrails: ["Block refunds"] },
    });
    expect(asked).toHaveBeenCalledWith({
      projectId,
      workflowId,
      workflowVersionId: nextVersionId,
    });
    expect(await publishedId()).toBe(versionId);

    await publish(nextVersionId);
    expect(await publishedId()).toBe(nextVersionId);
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
    const { publish, unpublish, publishedId, updated } = await setup({
      assertWorkflowUnpublishable: asked,
    });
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
    updated.mockClear();
    await unpublish();
    expect(asked).not.toHaveBeenCalled();
    expect(updated).not.toHaveBeenCalled();
  });
});

describe("given a gateway that may save a guardrail at any moment", () => {
  /** @scenario "No guardrail is saved between the check of a publish and the publish" */
  it("holds the project's guardrails across the check and the write", async () => {
    let isHeld = false;
    const seen: string[] = [];
    const see = (step: string) => void seen.push(`${step}, ${isHeld ? "held" : "not held"}`);
    const { publish, unpublish, repositories } = await setup({
      assertWorkflowPublishable: async () => see("check"),
      assertWorkflowUnpublishable: async () => see("check"),
    });
    await publish();
    const { lineage, workflows } = repositories;
    const hold = lineage.holdGuardrails.bind(lineage);
    lineage.holdGuardrails = ({ projectId: held, change }) =>
      hold({
        projectId: held,
        change: async (transaction) => {
          isHeld = held === projectId;
          return change(transaction).finally(() => (isHeld = false));
        },
      });
    const original = {
      publish: workflows.publish.bind(workflows),
      updateWorkflow: workflows.updateWorkflow.bind(workflows),
    };
    workflows.publish = (...write) => (see("write"), original.publish(...write));
    workflows.updateWorkflow = (...write) => (see("write"), original.updateWorkflow(...write));

    await publish(nextVersionId);
    expect(seen.splice(0)).toEqual(["check, held", "write, held"]);
    await unpublish();
    expect(seen.splice(0)).toEqual(["check, held", "write, held"]);
  });
});
