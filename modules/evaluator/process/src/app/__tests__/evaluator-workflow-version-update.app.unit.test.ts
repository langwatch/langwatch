import { describe, expect, it, vi } from "vitest";

import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

const codeConfig = {
  code: "def evaluate(data):\n  return True",
  inputs: [{ identifier: "output", type: "str" }],
  outputs: [{ identifier: "passed", type: "bool" }],
};

describe("pinning and unpinning a workflow evaluator", () => {
  /** @scenario "Another workflow version of an evaluator that runs waits for a click" */
  it("names the online evaluations a restore puts on another workflow version", async () => {
    const running = [{ id: "monitor_1", name: "Orders", evaluatorLabel: null }];
    const { app, store, createPinned } = setup({ running });
    const { id: evaluatorId } = await createPinned();
    store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
    await app.useWorkflowVersion({ id: evaluatorId, projectId, caller: ada });

    const older = await app.previewRestore({ projectId, evaluatorId, version: 2 });
    const same = await app.previewRestore({ projectId, evaluatorId, version: 3 });

    expect(older).toMatchObject({
      isAnotherWorkflowVersion: true,
      running: [{ id: "monitor_1", name: "Orders" }],
    });
    expect(same).toMatchObject({ isAnotherWorkflowVersion: false, running: [] });
  });

  describe("when the person stays on the published version", () => {
    /** @scenario "Staying on a version pins the evaluator" */
    it("appends a version pinned to the published workflow version", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();

      await app.useWorkflowVersion({
        id: created.id,
        projectId,
        workflowVersionId: "workflow_1_v1",
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions[0]).toMatchObject({
        version: 2,
        workflowVersionId: "workflow_1_v1",
        commitMessage: "Stays on workflow version 1",
        authorId: ada.id,
      });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
    });

    /** @scenario "Pinning the version the editor offered is refused once the workflow publishes nothing" */
    it("refuses the offered version once the workflow publishes nothing", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.unpublish("workflow_1");

      await expect(
        app.useWorkflowVersion({
          id: created.id,
          projectId,
          workflowVersionId: "workflow_1_v1",
          caller: ada,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_not_published" });
      expect((await app.getById({ id: created.id, projectId })).workflowVersionId ?? null).toBe(
        null,
      );
    });

    /** @scenario "Updating an evaluator whose workflow publishes nothing is refused" */
    it("refuses when the workflow publishes nothing", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.unpublish("workflow_1");

      await expect(
        app.useWorkflowVersion({ id: created.id, projectId, caller: ada }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_not_published" });
    });
  });

  describe("when the person unticks stay on version", () => {
    /** @scenario "Unticking stay on version unpins the evaluator" */
    it("appends a version that records no workflow version, so it follows the next publish", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      const unpinned = await app.followLatestWorkflowVersion({
        id: pinned.id,
        projectId,
        caller: ada,
      });

      expect(unpinned.workflowVersionId ?? null).toBeNull();
      const { versions } = await app.listVersions({ projectId, evaluatorId: pinned.id });
      expect(versions[0]).toMatchObject({
        version: 3,
        workflowVersionId: null,
        commitMessage: "Follows the latest workflow version",
      });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "published" });
    });

    /** @scenario "Unpinning an evaluator that already follows the latest writes nothing" */
    it("appends nothing when the evaluator follows the latest already", async () => {
      const { app, createEvaluator } = setup();
      const created = await createEvaluator();

      await app.followLatestWorkflowVersion({ id: created.id, projectId, caller: ada });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions).toHaveLength(1);
    });

    /** @scenario "Unpinning an evaluator that runs no workflow is refused" */
    it("refuses an evaluator that runs code", async () => {
      const { app } = setup();
      const code = await app.create({
        id: "evaluator_code",
        projectId,
        name: "Code judge",
        type: "code",
        config: codeConfig,
        caller: ada,
      });

      await expect(
        app.followLatestWorkflowVersion({ id: code.id, projectId, caller: ada }),
      ).rejects.toMatchObject({ code: "evaluator_invalid_type" });
    });
  });

  describe("when a pinned evaluator moves to the published version", () => {
    /** @scenario "Updating a pinned evaluator to the published workflow version keeps it pinned" */
    it("appends a version pinned to the newly published version", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await app.useWorkflowVersion({
        id: pinned.id,
        projectId,
        workflowVersionId: "workflow_1_v2",
        caller: ada,
      });

      const { versions } = await app.listVersions({ projectId, evaluatorId: pinned.id });
      expect(versions[0]).toMatchObject({
        workflowVersionId: "workflow_1_v2",
        commitMessage: "Stays on workflow version 2",
      });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v2" });
    });

    /** @scenario "Updating to a version the workflow no longer publishes is refused" */
    it("refuses the version the editor offered when a later one was published since", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      const offered = store.commit({
        workflowId: "workflow_1",
        inputs: ["question"],
        publish: true,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await expect(
        app.useWorkflowVersion({
          id: pinned.id,
          projectId,
          workflowVersionId: offered,
          caller: ada,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_version_not_published" });
      expect((await app.getById({ id: pinned.id, projectId })).workflowVersionId).toBe(
        "workflow_1_v1",
      );
    });

    /** @scenario "An evaluator version at a label keeps the workflow version it was pinned to" */
    it("keeps a labelled earlier version on the workflow version it was pinned to", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      await app.assignLabel({
        projectId,
        evaluatorId: pinned.id,
        label: "production",
        version: 2,
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });
      await app.useWorkflowVersion({ id: pinned.id, projectId, caller: ada });

      const head = await app.getById({ id: pinned.id, projectId });
      const atLabel = await app.atLabelOrLatest({ evaluator: head, label: "production" });
      expect(atLabel.workflowVersionId).toBe("workflow_1_v1");
      await expect(
        app.resolveWorkflowVersion({
          projectId,
          workflowId: "workflow_1",
          version: atLabel.version ?? null,
        }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v1" });
    });
  });

  describe("when a pinned evaluator is edited", () => {
    /** @scenario "Editing a pinned evaluator keeps its pin" */
    it("keeps the pin on a rename", async () => {
      const { app, createPinned } = setup();
      const pinned = await createPinned();

      const renamed = await app.update({
        id: pinned.id,
        projectId,
        data: { name: "Judge, renamed" },
        caller: ada,
      });

      expect(renamed.workflowVersionId).toBe("workflow_1_v1");
    });

    /** @scenario "Moving a pinned evaluator to another workflow unpins it" */
    it("unpins it when it moves to another workflow", async () => {
      const { app, store, createPinned } = setup();
      const pinned = await createPinned();
      store.add("workflow_b");
      store.commit({ workflowId: "workflow_b", inputs: ["answer"], publish: true });

      const moved = await app.update({
        id: pinned.id,
        projectId,
        data: { workflowId: "workflow_b" },
        caller: ada,
      });

      expect(moved.workflowVersionId ?? null).toBeNull();
    });

    /** @scenario "Moving an evaluator from a workflow to code clears its workflow version" */
    it("records no workflow version once the evaluator runs code", async () => {
      const { app, createPinned } = setup();
      const pinned = await createPinned();

      await app.update({
        id: pinned.id,
        projectId,
        data: { type: "code", workflowId: null, config: codeConfig },
        caller: ada,
      });

      const { versions } = await app.listVersions({ projectId, evaluatorId: pinned.id });
      expect(versions.map((row) => [row.type, row.workflowVersionId ?? null])).toEqual([
        ["code", null],
        ["workflow", "workflow_1_v1"],
        ["workflow", null],
      ]);
    });
  });

  describe("when the evaluator moves to another workflow before a pin change writes", () => {
    /** @scenario "A pin change never writes back a workflow the evaluator left meanwhile" */
    it("refuses both pin changes and leaves the evaluator on its new workflow", async () => {
      const { app, store, repository, versions, createPinned } = setup();
      store.add("workflow_2");
      store.commit({ workflowId: "workflow_2", inputs: ["question"], publish: true });
      const read = await createPinned();
      await app.update({
        id: read.id,
        projectId,
        data: { workflowId: "workflow_2" },
        caller: ada,
      });
      const staleRead = vi.spyOn(repository, "findById");

      staleRead.mockResolvedValueOnce(read);
      await expect(
        versions.followLatestWorkflowVersion({ id: read.id, projectId }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_changed" });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });
      staleRead.mockResolvedValueOnce(read);
      await expect(versions.useWorkflowVersion({ id: read.id, projectId })).rejects.toMatchObject({
        code: "evaluator_workflow_changed",
      });
      staleRead.mockRestore();
      expect((await app.getById({ id: read.id, projectId })).workflowId).toBe("workflow_2");
    });
  });
});
