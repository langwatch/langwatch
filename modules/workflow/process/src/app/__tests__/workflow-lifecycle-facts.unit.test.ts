/**
 * Workflow records a version with its fields while it is current, and an archive, as facts.
 * Spec: modules/workflow/specs/workflow-service.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { EventingCommands } from "@langwatch/eventing";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowDsl } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { HttpWorkflowChannels } from "../../channels/http/http.workflow.channels.ts";
import type { WorkflowLifecyclePipeline } from "../../eventing/workflow-lifecycle.pipeline.ts";
import { MemoryWorkflowRepositories } from "../../repositories/memory/memory.workflow.repositories.ts";
import type { StudioEventPreparer } from "../../services/studio-event-preparer.service.ts";
import { WorkflowCurrentVersionBackfillService } from "../../services/workflow-current-version-backfill.service.ts";
import { WorkflowService } from "../../services/workflow.service.ts";
import {
  type WorkflowDslMigration,
  type WorkflowExecution,
  type WorkflowId,
  WorkflowModule,
} from "../workflow.app.ts";

const reference = { workflowId: "workflow_1", projectId: "project_1" };
const UNRESOLVED = { inputFields: [], outputFields: [], fieldsResolved: false };

async function setup() {
  const repositories = MemoryWorkflowRepositories.create();
  await repositories.workflows.createWorkflow({
    id: reference.workflowId,
    projectId: reference.projectId,
    name: "Graph",
    icon: null,
    description: null,
  });
  for (const id of ["version_1", "version_2"]) {
    await repositories.workflows.createVersion({
      id,
      ...reference,
      parentId: null,
      version: id,
      autoSaved: false,
      commitMessage: id,
      authorId: "author_1",
      dsl: {} as WorkflowDsl,
    });
  }
  await repositories.workflows.updateWorkflow({
    id: reference.workflowId,
    projectId: reference.projectId,
    data: { currentVersionId: "version_2" },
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
  const app = await WorkflowModule.create({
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
        evaluators: createApiFixture<EvaluatorApi>({
          assertWorkflowUnpublishable: async () => void 0,
        }),
      },
    }),
    repositories,
  });
  type Commands = EventingCommands<WorkflowLifecyclePipeline>;
  const saved = vi.fn<Commands["recordWorkflowVersionSaved"]["send"]>(async () => void 0);
  const archived = vi.fn<Commands["recordWorkflowArchived"]["send"]>(async () => void 0);
  const changed = vi.fn<Commands["recordWorkflowChanged"]["send"]>(async () => void 0);
  app.connectLifecycleCommands(
    createApiFixture<Commands>({
      recordWorkflowVersionSaved: createApiFixture<Commands["recordWorkflowVersionSaved"]>({
        send: saved,
      }),
      recordWorkflowArchived: createApiFixture<Commands["recordWorkflowArchived"]>({
        send: archived,
      }),
      recordWorkflowChanged: createApiFixture<Commands["recordWorkflowChanged"]>({
        send: changed,
      }),
    }),
  );
  return { app, saved, archived, changed, repositories };
}

describe("workflow lifecycle facts", () => {
  describe("when a workflow is brought back and then archived", () => {
    /** @scenario "Archiving a workflow records the archived fact agents react to" */
    /** @scenario "A version recorded again carries its fields while it is current" */
    it("records the current version with its fields on an unarchive, then the archive", async () => {
      const { app, saved, archived } = await setup();

      await app.archive({
        id: reference.workflowId,
        projectId: reference.projectId,
        unarchive: true,
      });
      await vi.waitFor(() =>
        expect(saved).toHaveBeenCalledWith(
          expect.objectContaining({ ...reference, versionId: "version_2", fields: UNRESOLVED }),
        ),
      );
      expect(archived).not.toHaveBeenCalled();

      await app.archive({ id: reference.workflowId, projectId: reference.projectId });
      await vi.waitFor(() =>
        expect(archived).toHaveBeenCalledWith(expect.objectContaining(reference)),
      );
    });
  });

  describe("when a workflow's place in its project changes", () => {
    /** @scenario "Publishing or unpublishing a workflow records its changed fact" */
    it("records the changed fact on a publish and on an unpublish", async () => {
      const { app, changed } = await setup();
      const id = { id: reference.workflowId, projectId: reference.projectId };

      await app.publish({ ...id, versionId: "version_1" }, { id: "user_ada" });
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      await app.unpublish(id);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...reference, tenantId: reference.projectId }),
      );
    });

    /** @scenario "A copy, a restore or an evaluator flag change records the workflow's changed fact" */
    it("records the changed fact on a restore, and none on an archive", async () => {
      const { app, changed } = await setup();

      await app.archive({
        id: reference.workflowId,
        projectId: reference.projectId,
        unarchive: true,
      });
      await app.archive({ id: reference.workflowId, projectId: reference.projectId });

      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      expect(changed).toHaveBeenCalledWith(
        expect.objectContaining({ ...reference, tenantId: reference.projectId }),
      );
    });

    /** @scenario "A copy, a restore or an evaluator flag change records the workflow's changed fact" */
    it.each([true, false])(
      "records the changed fact when the evaluator flag is set to %s",
      async (isEvaluator) => {
        const { app, changed } = await setup();

        await app.setWorkflowFlags({ ...reference, isEvaluator });

        await vi.waitFor(() =>
          expect(changed).toHaveBeenCalledWith(expect.objectContaining(reference)),
        );
      },
    );

    /** @scenario "A copy, a restore or an evaluator flag change records the workflow's changed fact" */
    it("records the changed fact under the project a Studio copy lands in", async () => {
      const { app, changed } = await setup();

      const { workflowId } = await app.copyStudioWorkflow({
        workflow: {
          id: reference.workflowId,
          name: "Graph",
          icon: null,
          description: null,
          latestVersion: {
            dsl: {
              workflow_id: reference.workflowId,
              spec_version: "1.4",
              name: "Graph",
              icon: "x",
              description: "x",
              version: "1",
              nodes: [],
              edges: [],
              state: {},
            },
          },
        },
        sourceProjectId: reference.projectId,
        targetProjectId: "project_2",
      });

      await vi.waitFor(() =>
        expect(changed).toHaveBeenCalledWith(
          expect.objectContaining({ workflowId, projectId: "project_2", tenantId: "project_2" }),
        ),
      );
      expect(changed.mock.calls[0]?.[0].changeId).not.toBe("");
    });
  });

  describe("when the fields of a version are asked for", () => {
    /** @scenario "A version recorded again carries its fields while it is current" */
    it("answers them for the current version only, and none once the workflow is archived", async () => {
      const { repositories } = await setup();
      const workflows = WorkflowService.create({
        repository: repositories.workflows,
        datasets: createApiFixture<DatasetApi>(),
        execution: createApiFixture<WorkflowExecution>(),
        studioEvents: createApiFixture<StudioEventPreparer>(),
        dslMigration: createApiFixture<WorkflowDslMigration>(),
        ids: createApiFixture<WorkflowId>(),
      });

      expect(
        await workflows.findCurrentVersionFacts({ ...reference, versionId: "version_1" }),
      ).toEqual([]);
      expect(await workflows.findCurrentVersionFacts(reference)).toEqual([
        { versionId: "version_2", authorId: "author_1", fields: UNRESOLVED },
      ]);
      await workflows.archiveLinked(reference);
      expect(await workflows.findCurrentVersionFacts(reference)).toEqual([]);
    });
  });

  describe("when the deploy backfill runs", () => {
    async function backfillSetup() {
      const facts = await setup();
      const { workflows } = facts.repositories;
      for (const [id, projectId] of [
        ["workflow_2", "project_2"],
        ["workflow_3", "project_1"],
      ] as const) {
        await workflows.createWorkflow({ id, projectId, name: id, icon: null, description: null });
      }
      await workflows.archiveLinked({ workflowId: "workflow_3", projectId: "project_1" });
      const backfill = WorkflowCurrentVersionBackfillService.create({
        workflows,
        versions: facts.app,
      });
      return { ...facts, backfill };
    }

    /** @scenario "The deploy backfill records each live workflow's current version with its fields" */
    it("records the current version of each live workflow with its fields once", async () => {
      const { backfill, saved } = await backfillSetup();
      const done: string[] = [];

      const report = await backfill.recordLiveWorkflows({
        dryRun: false,
        signal: new AbortController().signal,
        afterTenantId: null,
        onTenantDone: async ({ tenantId }) => void done.push(tenantId),
      });

      expect(report).toEqual({ tenants: 2, liveWorkflows: 2, versionsRecorded: 1 });
      expect(saved).toHaveBeenCalledTimes(1);
      expect(saved).toHaveBeenCalledWith(
        expect.objectContaining({ ...reference, versionId: "version_2", fields: UNRESOLVED }),
      );
      expect(done).toEqual(["project_1", "project_2"]);
    });

    /** @scenario "The deploy backfill records each live workflow's current version with its fields" */
    it("records nothing on a dry run, and skips the projects a resumed run finished", async () => {
      const { backfill, saved } = await backfillSetup();
      const onTenantDone = vi.fn(async () => void 0);
      const signal = new AbortController().signal;

      const dry = await backfill.recordLiveWorkflows({
        dryRun: true,
        signal,
        afterTenantId: null,
        onTenantDone,
      });
      const resumed = await backfill.recordLiveWorkflows({
        dryRun: false,
        signal,
        afterTenantId: "project_1",
        onTenantDone,
      });

      expect(dry).toEqual({ tenants: 2, liveWorkflows: 2, versionsRecorded: 0 });
      expect(resumed).toEqual({ tenants: 1, liveWorkflows: 1, versionsRecorded: 0 });
      expect(saved).not.toHaveBeenCalled();
      expect(onTenantDone).toHaveBeenCalledTimes(1);
    });
  });
});
