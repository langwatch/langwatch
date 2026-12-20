import { describe, expect, it } from "vitest";

import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

describe("updating a workflow evaluator's workflow version", () => {
  describe("when the person updates the evaluator to the published version", () => {
    /** @scenario "Updating the evaluator moves it to the published workflow version" */
    it("appends a version that records the published workflow version", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await app.useWorkflowVersion({ id: created.id, projectId, caller: ada });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions[0]).toMatchObject({
        version: 2,
        workflowVersionId: "workflow_1_v2",
        commitMessage: "Runs workflow version 2",
        authorId: ada.id,
      });
      await expect(
        app.resolveWorkflowVersion({ projectId, workflowId: "workflow_1" }),
      ).resolves.toEqual({ kind: "pinned", workflowVersionId: "workflow_1_v2" });
    });

    /** @scenario "Updating to a version the workflow no longer publishes is refused" */
    it("refuses the version the editor offered when a later one was published since", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      const offered = store.commit({
        workflowId: "workflow_1",
        inputs: ["question"],
        publish: true,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });

      await expect(
        app.useWorkflowVersion({
          id: created.id,
          projectId,
          workflowVersionId: offered,
          caller: ada,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_version_not_published" });

      const head = await app.getById({ id: created.id, projectId });
      expect(head.workflowVersionId).toBe("workflow_1_v1");
    });

    /** @scenario "Moving an evaluator from a workflow to code clears its workflow version" */
    it("records no workflow version once the evaluator runs code", async () => {
      const { app, createEvaluator } = setup();
      const created = await createEvaluator();

      await app.update({
        id: created.id,
        projectId,
        data: {
          type: "code",
          workflowId: null,
          config: {
            code: "def evaluate(data):\n  return True",
            inputs: [{ identifier: "output", type: "str" }],
            outputs: [{ identifier: "passed", type: "bool" }],
          },
        },
        caller: ada,
      });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions.map((row) => [row.type, row.workflowVersionId])).toEqual([
        ["code", null],
        ["workflow", "workflow_1_v1"],
      ]);
    });

    /** @scenario "Moving an evaluator back from code to its workflow records the published version" */
    it("records the published version again once the evaluator runs its workflow again", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      const code = {
        code: "def evaluate(data):\n  return True",
        inputs: [{ identifier: "output", type: "str" }],
        outputs: [{ identifier: "passed", type: "bool" }],
      };
      await app.update({
        id: created.id,
        projectId,
        data: { type: "code", config: code },
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question"], publish: true });

      const back = await app.update({
        id: created.id,
        projectId,
        data: { type: "workflow", config: {} },
        caller: ada,
      });

      expect(back.workflowVersionId).toBe("workflow_1_v2");
      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions.map((row) => [row.type, row.workflowVersionId])).toEqual([
        ["workflow", "workflow_1_v2"],
        ["code", null],
        ["workflow", "workflow_1_v1"],
      ]);
    });

    /** @scenario "An evaluator version at a label keeps the workflow version it recorded" */
    it("keeps a labelled earlier version on the workflow version it recorded", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      await app.assignLabel({
        projectId,
        evaluatorId: created.id,
        label: "production",
        version: 1,
        caller: ada,
      });
      store.commit({ workflowId: "workflow_1", inputs: ["question", "context"], publish: true });
      await app.useWorkflowVersion({ id: created.id, projectId, caller: ada });

      const head = await app.getById({ id: created.id, projectId });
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

    /** @scenario "Updating to the published version when it already runs it writes nothing" */
    it("appends nothing when it already runs the published version", async () => {
      const { app, createEvaluator } = setup();
      const created = await createEvaluator();

      await app.useWorkflowVersion({ id: created.id, projectId, caller: ada });

      const { versions } = await app.listVersions({ projectId, evaluatorId: created.id });
      expect(versions).toHaveLength(1);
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

    /** @scenario "Pinning the version the editor offered is refused once the workflow publishes nothing" */
    it("refuses the offered version once the workflow publishes nothing", async () => {
      const { app, store, createEvaluator } = setup();
      const created = await createEvaluator();
      const offered = store.commit({
        workflowId: "workflow_1",
        inputs: ["context"],
        publish: true,
      });
      store.unpublish("workflow_1");

      await expect(
        app.useWorkflowVersion({
          id: created.id,
          projectId,
          workflowVersionId: offered,
          caller: ada,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_not_published" });
      expect((await app.getById({ id: created.id, projectId })).workflowVersionId).toBe(
        "workflow_1_v1",
      );
    });
  });
});
