import type { AuthzApi } from "@langwatch/authz-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { MonitorRunningEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  WorkflowNotFoundError,
  WorkflowVersionNotFoundError,
  type WorkflowApi,
  type WorkflowEvaluatorFields,
} from "@langwatch/workflow-contract";

import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import { EvaluatorWorkflowPinService } from "../../services/evaluator-workflow-pin.service.ts";
import { EvaluatorWorkflowVersionService } from "../../services/evaluator-workflow-version.service.ts";
import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

export const projectId = "project-1";
export const ada = { type: "user", id: "user_ada" } as const;

/** One workflow's committed versions, each the entry inputs it reads, and the one it publishes. */
export function workflowStore() {
  const workflows = new Map<
    string,
    { versions: { id: string; version: string; inputs: string[] }[]; publishedId: string | null }
  >();
  const add = (workflowId: string) =>
    workflows.set(workflowId, { versions: [], publishedId: null });
  const commit = (input: { workflowId: string; inputs: string[]; publish: boolean }) => {
    const workflow = workflows.get(input.workflowId)!;
    const number = workflow.versions.length + 1;
    const id = `${input.workflowId}_v${number}`;
    workflow.versions.push({ id, version: String(number), inputs: input.inputs });
    if (input.publish) workflow.publishedId = id;
    return id;
  };
  const require = (workflowId: string) => {
    const workflow = workflows.get(workflowId);
    if (!workflow) throw new WorkflowNotFoundError(workflowId, projectId);
    return workflow;
  };
  const api: Partial<WorkflowApi> = {
    assertInProject: async ({ workflowId }) => void require(workflowId),
    setWorkflowFlags: async () => void 0,
    getById: async ({ id }) =>
      ({ id, name: "Judge", icon: null, publishedId: require(id).publishedId }) as never,
    getFields: async ({ workflowId, versionId }): Promise<WorkflowEvaluatorFields> => {
      const workflow = require(workflowId);
      const named = versionId ? workflow.versions.find((row) => row.id === versionId) : undefined;
      if (versionId && !named) throw new WorkflowVersionNotFoundError(versionId);
      const current = named ?? workflow.versions.at(-1);
      const published = workflow.versions.find((row) => row.id === workflow.publishedId);
      return {
        workflowId,
        workflowName: "Judge",
        fields: (current?.inputs ?? []).map((identifier) => ({ identifier, type: "str" })),
        outputFields: [],
        ...(named ? { version: { id: named.id, version: named.version } } : {}),
        published: published ? { id: published.id, version: published.version } : null,
      };
    },
  };
  return {
    add,
    commit,
    api,
    archive: (workflowId: string) => void workflows.delete(workflowId),
    unpublish: (workflowId: string) => void (require(workflowId).publishedId = null),
  };
}

export function setup({
  guardrails,
  running = [],
}: { guardrails?: Partial<GatewayApi>; running?: readonly MonitorRunningEvaluator[] } = {}) {
  const store = workflowStore();
  store.add("workflow_1");
  store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
  const repository = MemoryEvaluatorRepository.create();
  const permissions = createApiFixture<AuthzApi>({
    hasPermission: async () => true,
    getScope: async () => ({ type: "project", id: projectId }) as never,
    can: async () => true,
  });
  const { app } = createEvaluatorTestApp({
    repository,
    permissions,
    workflows: store.api,
    ...(guardrails ? { guardrails } : {}),
    running,
  });
  const workflows = store.api as Pick<WorkflowApi, "getFields">;
  const versions = EvaluatorWorkflowVersionService.create({ repository, workflows });
  const pins = EvaluatorWorkflowPinService.create({
    repository,
    workflows,
    guardrails: { assertKeepsRunning: async () => void 0 },
  });
  const createEvaluator = (workflowId = "workflow_1") =>
    app.create({
      id: `evaluator_${workflowId}`,
      projectId,
      name: "Judge",
      type: "workflow",
      config: {},
      workflowId,
      caller: ada,
    });
  /** A workflow evaluator a person pinned to the published version in the editor. */
  const createPinned = async (workflowId = "workflow_1") => {
    const created = await createEvaluator(workflowId);
    return app.useWorkflowVersion({ id: created.id, projectId, caller: ada });
  };
  return { app, store, repository, versions, pins, createEvaluator, createPinned };
}
