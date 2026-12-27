import { LANGUAGE_DETECTION } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { ada, projectId, setup } from "./evaluator-workflow-version.fixture.ts";

describe("restoring an evaluator version", () => {
  describe("when another evaluator runs the old version's workflow now", () => {
    /** @scenario "A restore that would take another evaluator's workflow is refused" */
    it("refuses and adds no version", async () => {
      const { app, store, createEvaluator } = setup();
      const { id } = await createEvaluator();
      store.add("workflow_2");
      await app.update({ id, projectId, data: { workflowId: "workflow_2" }, caller: ada });
      await app.create({
        id: "evaluator_other",
        projectId,
        name: "Other judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
        caller: ada,
      });

      await expect(
        app.restoreVersion({ projectId, evaluatorId: id, version: 1, caller: ada }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_already_assigned" });
      expect((await app.listVersions({ projectId, evaluatorId: id })).versions).toHaveLength(2);
    });
  });

  describe("when the old version's workflow is archived", () => {
    /** @scenario "A restore of a version whose workflow is archived is refused" */
    it("refuses and adds no version", async () => {
      const { app, store, createEvaluator } = setup();
      const { id } = await createEvaluator();
      store.add("workflow_2");
      await app.update({ id, projectId, data: { workflowId: "workflow_2" }, caller: ada });
      store.archive("workflow_1");

      await expect(
        app.restoreVersion({ projectId, evaluatorId: id, version: 1, caller: ada }),
      ).rejects.toMatchObject({ code: "workflow_not_found" });
      expect((await app.listVersions({ projectId, evaluatorId: id })).versions).toHaveLength(2);
      await expect(app.getById({ id, projectId })).resolves.toMatchObject({
        version: 2,
        workflowId: "workflow_2",
      });
    });

    /** @scenario "A restore of a version whose workflow is archived is refused" */
    it("refuses an older name of an evaluator that still runs the workflow", async () => {
      const { app, store, createEvaluator } = setup();
      const { id } = await createEvaluator();
      await app.update({ id, projectId, data: { name: "Renamed" }, caller: ada });
      store.archive("workflow_1");

      await expect(
        app.restoreVersion({ projectId, evaluatorId: id, version: 1, caller: ada }),
      ).rejects.toMatchObject({ code: "workflow_not_found" });
      expect((await app.listVersions({ projectId, evaluatorId: id })).versions).toHaveLength(2);
    });
  });

  describe("when the old version ran a retired check", () => {
    /** @scenario "A restore of a check that no longer runs is refused" */
    it("refuses and keeps the latest version", async () => {
      const { app, repository } = setup();
      const { id } = await repository.create({
        id: "evaluator_1",
        projectId,
        name: "Language",
        type: "evaluator",
        config: { evaluatorType: LANGUAGE_DETECTION, settings: {} },
      });
      await app.update({
        id,
        projectId,
        data: { config: { evaluatorType: "langevals/llm_boolean", settings: {} } },
        caller: ada,
      });

      await expect(
        app.restoreVersion({ projectId, evaluatorId: id, version: 1, caller: ada }),
      ).rejects.toMatchObject({ code: "evaluator_invalid_type" });
      expect((await app.getById({ id, projectId })).version).toBe(2);
    });
  });
});
