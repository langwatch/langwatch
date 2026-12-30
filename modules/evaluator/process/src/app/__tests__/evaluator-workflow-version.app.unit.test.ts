import { describe, expect, it } from "vitest";

import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

describe("the workflow version a workflow evaluator runs", () => {
  /** @scenario "Creating a workflow evaluator records no workflow version" */
  it("records no workflow version when created", async () => {
    const { app, createEvaluator } = setup();
    const created = await createEvaluator();

    expect(created.workflowVersionId ?? null).toBeNull();
    const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
    expect(versions.map((row) => row.workflowVersionId ?? null)).toEqual([null]);
  });

  describe("when the evaluator follows the latest version", () => {
    /** @scenario "Publishing a new workflow version moves an evaluator that follows the latest" */
    it("runs and reads the fields of each newly published version", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await expect(
        app.resolveWorkflowVersion({
          projectId,
          workflowId: "workflow_1",
          evaluatorId: created.id,
        }),
      ).resolves.toEqual({ kind: "published" });
      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question", "context"]);
      expect(withFields?.workflowVersion).toBeUndefined();
      expect(withFields?.publishedWorkflowVersion).toEqual({ id: "workflow_1_v2", version: "2" });
    });

    /** @scenario "A saved draft does not move an evaluator that follows the latest" */
    it("keeps the published version's fields when a draft is saved", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: false });

      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question"]);
      const resolved = await app.resolveForExecution({ idOrSlug: created.id, projectId });
      expect(resolved.requiredFields).toEqual(["question"]);
    });
  });

  /** @scenario "A workflow that no evaluator wraps runs its published version" */
  it("runs the published version of a workflow no evaluator wraps", async () => {
    const { app } = setup();

    await expect(
      app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
    ).resolves.toEqual({ kind: "published" });
  });

  describe("when the evaluator is pinned", () => {
    /** @scenario "A pinned evaluator says which version it runs and which one is published" */
    it("keeps running its version and says which one the workflow publishes", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
      const withFields = await app.findByIdWithFields({ id: pinned.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question"]);
      expect(withFields?.workflowVersion).toEqual({ id: "workflow_1_v1", version: "1" });
      expect(withFields?.publishedWorkflowVersion).toEqual({ id: "workflow_1_v2", version: "2" });
    });
  });

  describe("when a run names an evaluator version", () => {
    /** @scenario "A run at an evaluator version that ran another workflow uses that version's pin" */
    it("reads a version's pin only for the workflow that version ran", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      store.add("workflow_b");
      store.commit({ workflowId: "workflow_b", inputs: ["answer"], publish: true });
      await app.update({
        id: pinned.id,
        projectId,
        data: { workflowId: "workflow_b" },
        caller: ada,
      });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1", version: 2 }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_b", version: 3 }),
      ).resolves.toEqual({ kind: "published" });
    });

    /** @scenario "A run that names its evaluator reads that evaluator's pin, not another's" */
    it("reads the named evaluator's pin when another evaluator wraps the workflow now", async () => {
      const { app, store, createPinned } = setup();
      const first = await createPinned();
      store.add("workflow_b");
      store.commit({ workflowId: "workflow_b", inputs: ["answer"], publish: true });
      await app.update({
        id: first.id,
        projectId,
        data: { workflowId: "workflow_b" },
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
      const second = await app.create({
        id: "evaluator_second",
        projectId,
        name: "Second judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
        caller: ada,
      });
      await app.useWorkflowVersion({ id: second.id, projectId, caller: ada });

      await expect(
        app.resolveWorkflowVersion({
          projectId,
          workflowId: "workflow_1",
          evaluatorId: first.id,
          version: 2,
        }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
    });

    /** @scenario "A run that names an evaluator archived since never reads another evaluator's pin" */
    it("runs the published version when the named evaluator was archived", async () => {
      const { app, store, createEvaluator } = setup();
      const first = await createEvaluator();
      await app.archive({ id: first.id, projectId, caller: ada });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
      const second = await app.create({
        id: "evaluator_second",
        projectId,
        name: "Second judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
        caller: ada,
      });
      await app.useWorkflowVersion({ id: second.id, projectId, caller: ada });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1", evaluatorId: first.id }),
      ).resolves.toEqual({ kind: "published" });
    });
  });
});
