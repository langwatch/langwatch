import type { WorkflowDsl } from "@langwatch/workflow-contract";
/**
 * @vitest-environment node
 * The contract every workflow backend answers the same way, run against
 * each backend the package can reach. The memory tier always runs it; a
 * Postgres backend joins as a second row when this package declares that datastore.
 */
import { describe, expect, it } from "vitest";

import { MemoryWorkflowRepositories } from "../memory/memory.workflow.repositories.ts";
import type { WorkflowRepositories } from "../workflow-repositories.registry.ts";

const backends: readonly { name: string; create: () => WorkflowRepositories }[] = [
  { name: "memory", create: () => MemoryWorkflowRepositories.create() },
];

const projectId = "project_1";

const dslFor = (version: string): WorkflowDsl =>
  ({ name: "Triage", version, nodes: [], edges: [] }) as WorkflowDsl;

function draftFor(id: string) {
  return {
    id,
    projectId,
    name: "Triage",
    icon: "🔍",
    description: "A copy",
    isEvaluator: false,
    isComponent: false,
    copiedFromWorkflowId: "workflow_1",
  };
}

async function withWorkflow(repositories: WorkflowRepositories, id = "workflow_1") {
  await repositories.workflows.createWorkflow({
    id,
    projectId,
    name: "Triage",
    icon: "🔍",
    description: null,
  });

  return repositories.workflows;
}

describe.each(backends)("given the $name workflow backend", (backend) => {
  describe("when a workflow is written and read back", () => {
    it("answers with the workflow it stored", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);

      const found = await repositories.workflows.findById({ id: "workflow_1", projectId });

      expect(found?.name).toBe("Triage");
    });

    it("answers null for a workflow of another project", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);

      const found = await repositories.workflows.findById({
        id: "workflow_1",
        projectId: "project_2",
      });

      expect(found).toBeNull();
    });

    it("hides an archived workflow unless it is asked for", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);
      await repositories.workflows.archiveLinked({ workflowId: "workflow_1", projectId });

      await expect(
        repositories.workflows.findById({ id: "workflow_1", projectId }),
      ).resolves.toBeNull();
      await expect(
        repositories.workflows.findById({ id: "workflow_1", projectId, includeArchived: true }),
      ).resolves.not.toBeNull();
      await expect(repositories.workflows.findAll({ projectId })).resolves.toEqual([]);
    });
  });

  describe("when versions are committed", () => {
    it("reads the published version back through the workflow's pointer", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);
      await repositories.workflows.createVersion({
        id: "version_1",
        workflowId: "workflow_1",
        projectId,
        parentId: null,
        version: "1.0",
        autoSaved: false,
        commitMessage: "first",
        dsl: dslFor("1.0"),
      });
      await repositories.workflows.publish({
        id: "workflow_1",
        projectId,
        versionId: "version_1",
      });

      const published = await repositories.workflows.findPublishedVersion({
        workflowId: "workflow_1",
        projectId,
      });

      expect(published?.commitMessage).toBe("first");
    });

    it("answers null for a published version a workflow never named", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);

      await expect(
        repositories.workflows.findPublishedVersion({ workflowId: "workflow_1", projectId }),
      ).resolves.toBeNull();
    });

    it("names the parent commit in the version history", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);
      await repositories.workflows.createVersion({
        id: "version_1",
        workflowId: "workflow_1",
        projectId,
        parentId: null,
        version: "1.0",
        autoSaved: false,
        commitMessage: "first",
        dsl: dslFor("1.0"),
      });
      await repositories.workflows.createVersion({
        id: "version_2",
        workflowId: "workflow_1",
        projectId,
        parentId: "version_1",
        version: "1.1",
        autoSaved: false,
        commitMessage: "second",
        dsl: dslFor("1.1"),
      });

      const history = await repositories.workflows.findVersionHistory({
        workflowId: "workflow_1",
        projectId,
        includeDsl: false,
      });

      expect(history.map((entry) => entry.parent?.commitMessage)).toContain("first");
    });
  });

  describe("when a copy row is written", () => {
    it("reads the copy back as a workflow of the project", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);
      await repositories.workflowRows.create(draftFor("workflow_2"));

      const copies = await repositories.workflows.findCopies({
        workflowId: "workflow_1",
        projectId,
      });

      expect(copies.map((copy) => copy.id)).toEqual(["workflow_2"]);
    });
  });

  describe("when staff count the workflows saved on a model", () => {
    /** @scenario "A workflow's models are read from the version that runs" */
    it("reads the model of an llm parameter in the latest version", async () => {
      const repositories = backend.create();
      await withWorkflow(repositories);
      const node: WorkflowDsl["nodes"][number] = {
        id: "llm",
        type: "signature",
        position: { x: 0, y: 0 },
        data: {
          name: "Answer",
          parameters: [{ identifier: "llm", type: "llm", value: { model: "openai/gpt-6-luna" } }],
        },
      };
      await repositories.workflows.createVersion({
        id: "version_1",
        workflowId: "workflow_1",
        projectId,
        parentId: null,
        version: "1.0",
        autoSaved: false,
        commitMessage: "first",
        dsl: { ...dslFor("1.0"), nodes: [node] },
      });
      await repositories.workflows.setVersionPointers({
        id: "workflow_1",
        projectId,
        currentVersionId: "version_1",
      });

      await expect(
        repositories.workflowRows.countByModel({
          models: ["openai/gpt-6-luna", "openai/gpt-5.4"],
          pinnedVersionIds: [],
        }),
      ).resolves.toEqual([{ model: "openai/gpt-6-luna", projectId, workflows: 1 }]);
      const published = (pinnedVersionIds: string[]) =>
        repositories.workflowRows.countByModel({
          models: ["openai/gpt-6-luna"],
          pinnedVersionIds,
          publishedOnly: true,
        });
      await expect(published([])).resolves.toEqual([]);
      // A version an evaluator is pinned to does not run while the workflow is not published.
      await expect(published(["version_1"])).resolves.toEqual([]);

      await repositories.workflows.createVersion({
        id: "version_2",
        workflowId: "workflow_1",
        projectId,
        parentId: "version_1",
        version: "1.1",
        autoSaved: false,
        commitMessage: "second",
        dsl: dslFor("1.1"),
      });
      await repositories.workflows.setVersionPointers({
        id: "workflow_1",
        projectId,
        latestVersionId: "version_2",
        currentVersionId: "version_2",
      });
      const replacedOn = (pinnedVersionIds: string[]) =>
        repositories.workflowRows.countByModel({ models: ["openai/gpt-6-luna"], pinnedVersionIds });

      await expect(replacedOn([])).resolves.toEqual([]);
      const running = () =>
        repositories.workflowRows.findRunningModels({ projectId, models: ["openai/gpt-6-luna"] });
      await expect(running()).resolves.toEqual([]);
      await repositories.workflows.publish({
        id: "workflow_1",
        projectId,
        versionId: "version_1",
      });
      await expect(running()).resolves.toEqual([
        { workflowId: "workflow_1", models: ["openai/gpt-6-luna"] },
      ]);
      await expect(replacedOn(["version_1"])).resolves.toEqual([
        { model: "openai/gpt-6-luna", projectId, workflows: 1 },
      ]);

      const namedOnceLive = async (versionId: string) => {
        await repositories.workflows.publish({ id: "workflow_1", projectId, versionId });
        const [use] = await repositories.workflowRows.findOnModels({
          models: ["openai/gpt-6-luna"],
          pinnedVersionIds: ["version_1"],
          publishedOnly: true,
        });
        return use;
      };
      const named = {
        model: "openai/gpt-6-luna",
        projectId,
        workflowId: "workflow_1",
        name: expect.any(String),
        isPinned: true,
      };
      await expect(namedOnceLive("version_2")).resolves.toEqual(named);
      await expect(namedOnceLive("version_1")).resolves.toEqual(named);
      await expect(published([])).resolves.toHaveLength(1);
    });
  });
});
