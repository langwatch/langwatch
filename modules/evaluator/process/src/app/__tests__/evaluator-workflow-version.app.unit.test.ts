import { beforeEach, describe, expect, it } from "vitest";

import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

describe("the workflow version a workflow evaluator runs", () => {
  /** @scenario "Creating a workflow evaluator records the published workflow version" */
  it("records the published version when created", async () => {
    const { app, createEvaluator } = setup();
    const created = await createEvaluator();

    expect(created.workflowVersionId).toBe("workflow_1_v1");
    const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
    expect(versions.map((row) => row.workflowVersionId)).toEqual(["workflow_1_v1"]);
  });

  describe("when a new workflow version is published", () => {
    let app: ReturnType<typeof setup>["app"];
    let created: Awaited<ReturnType<ReturnType<typeof setup>["createEvaluator"]>>;

    beforeEach(async () => {
      const context = setup();
      app = context.app;
      created = await context.createEvaluator();
      context.store.commit({
        workflowId: "workflow_1",
        inputs: ["question", "context"],
        publish: true,
      });
    });

    /** @scenario "Publishing a new workflow version leaves the evaluator on its version" */
    it("keeps running and reading the fields of the version it recorded", async () => {
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question"]);
    });

    /** @scenario "The evaluator says a newer workflow version is published" */
    it("says which version it runs and which one the workflow publishes", async () => {
      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.workflowVersion).toEqual({ id: "workflow_1_v1", version: "1" });
      expect(withFields?.publishedWorkflowVersion).toEqual({ id: "workflow_1_v2", version: "2" });
    });
  });

  /** @scenario "A workflow that no evaluator wraps runs its published version" */
  it("runs the published version of a workflow no evaluator wraps", async () => {
    const { app } = setup();

    await expect(
      app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
    ).resolves.toEqual({ kind: "published" });
  });

  describe("when a run names an evaluator version", () => {
    /** @scenario "A run at an evaluator version that ran another workflow uses that version's pin" */
    it("reads a version's pin only for the workflow that version ran", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.add("workflow_b");
      store.commit({ workflowId: "workflow_b", inputs: ["answer"], publish: true });
      await app.update({
        id: created.id,
        projectId,
        data: { workflowId: "workflow_b" },
        caller: ada,
      });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1", version: 1 }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_b", version: 1 }),
      ).resolves.toEqual({ kind: "published" });
    });

    /** @scenario "A run that names its evaluator reads that evaluator's pin, not another's" */
    it("reads the named evaluator's pin when another evaluator wraps the workflow now", async () => {
      const { app, store, createEvaluator } = setup();
      const first = await createEvaluator();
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
      expect(second.workflowVersionId).toBe("workflow_1_v2");

      await expect(
        app.resolveWorkflowVersion({
          projectId,
          workflowId: "workflow_1",
          evaluatorId: first.id,
          version: 1,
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
      expect(second.workflowVersionId).toBe("workflow_1_v2");
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });

      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1", evaluatorId: first.id }),
      ).resolves.toEqual({ kind: "published" });
    });
  });

  describe("when the evaluator records no workflow version", () => {
    /** @scenario "An evaluator that records no workflow version offers to pin the published one" */
    it("reads the current fields and names the published version", async () => {
      const { app, store, createEvaluator } = setup();
      store.add("workflow_draft");
      store.commit({ workflowId: "workflow_draft", inputs: ["answer"], publish: false });
      const created = await createEvaluator("workflow_draft");
      store.commit({ workflowId: "workflow_draft", inputs: ["answer"], publish: true });

      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(created.workflowVersionId).toBeNull();
      expect(withFields?.workflowVersion).toBeUndefined();
      expect(withFields?.publishedWorkflowVersion).toEqual({
        id: "workflow_draft_v2",
        version: "2",
      });
    });

    /** @scenario "An evaluator that records no workflow version asks for the published version's fields" */
    it("asks for the published version's fields, not a later draft's", async () => {
      const { app, repository, store, createEvaluator } = setup();
      const created = await createEvaluator();
      await repository.update({ id: created.id, projectId, data: {}, workflowVersionId: null });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: false });

      const withFields = await app.findByIdWithFields({ id: created.id, projectId });
      expect(withFields?.fields.map((field) => field.identifier)).toEqual(["question"]);
      expect(withFields?.workflowVersion).toBeUndefined();
      expect(withFields?.publishedWorkflowVersion).toEqual({ id: "workflow_1_v1", version: "1" });
      const resolved = await app.resolveForExecution({ idOrSlug: created.id, projectId });
      expect(resolved.requiredFields).toEqual(["question"]);
    });
  });
});
