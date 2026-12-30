/**
 * @vitest-environment node
 *
 * Tests the monitor application layer over the memory repository.
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  MonitorNotFoundError,
  type MonitorPatchInput,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { assertMonitorCheckRunnable } from "../../rules/monitor-check.rules.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeMonitorReplication,
} from "./monitor.fixture.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");

const existing: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: "project-1",
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Toxicity Monitor",
  slug: "toxicity-monitor-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [{ field: "trace.input", rule: "contains", value: "hello" }],
  parameters: { model: "openai/gpt-5-mini" },
  mappings: { mapping: { input: "trace.input" }, expansions: [] },
  sample: 0.5,
  level: "trace",
  threadIdleTimeout: 900,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};

/** The app over a repository already holding {@link existing}. */
function harness(
  overrides: Parameters<typeof createMonitorTestApp>[0] = {},
  seeded: MonitorWithEvaluator[] = [existing],
) {
  const repository = MemoryMonitorRepository.create({ seed: seeded });
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator-2"]),
    ...overrides,
  });

  return { app, repository };
}

async function patchWith(changes: MonitorPatchInput["changes"]) {
  const { app } = harness();

  return app.patch({ id: "monitor-1", projectId: "project-1", changes });
}

describe("MonitorModule", () => {
  describe("when the monitors running one evaluator are asked for", () => {
    it("answers them by id and name, and none that run another evaluator", async () => {
      const { app } = harness({}, [
        existing,
        { ...existing, id: "monitor-2", name: "Tone", evaluatorId: "evaluator-2" },
      ]);

      await expect(
        app.findByEvaluator({ projectId: "project-1", evaluatorId: "evaluator-1" }),
      ).resolves.toEqual([{ id: "monitor-1", name: "Toxicity Monitor" }]);
    });
  });

  describe("when a partial update mentions one field", () => {
    it("keeps every field the caller did not mention", async () => {
      const updated = await patchWith({ name: "Renamed" });

      expect(updated).toMatchObject({
        id: "monitor-1",
        projectId: "project-1",
        name: "Renamed",
        checkType: "langevals/llm_boolean",
        executionMode: "ON_MESSAGE",
        preconditions: [{ field: "trace.input", rule: "contains", value: "hello" }],
        parameters: { model: "openai/gpt-5-mini" },
        mappings: { mapping: { input: "trace.input" }, expansions: [] },
        sample: 0.5,
        level: "trace",
        threadIdleTimeout: 900,
      });
    });

    it("replaces only what it did mention", async () => {
      const updated = await patchWith({ sample: 0.1, level: "thread" });

      expect(updated).toMatchObject({ sample: 0.1, level: "thread", name: "Toxicity Monitor" });
    });
  });

  describe("when a partial update sends an explicit null", () => {
    it("clears the thread idle timeout rather than keeping the old one", async () => {
      await expect(patchWith({ threadIdleTimeout: null })).resolves.toMatchObject({
        threadIdleTimeout: null,
      });
    });

    it("refuses an evaluator removal, because a monitor needs one", async () => {
      await expect(patchWith({ evaluatorId: null })).rejects.toMatchObject({
        code: "monitor_evaluator_required",
      });
    });
  });

  describe("when a partial update mentions neither the enabled flag nor the evaluator", () => {
    it("leaves both as they were", async () => {
      const updated = await patchWith({ name: "Renamed" });

      expect(updated.enabled).toBe(true);
      expect(updated.evaluatorId).toBe("evaluator-1");
    });
  });

  describe("when the monitor's stored settings no longer parse", () => {
    it("stores an empty settings object rather than failing every later edit", async () => {
      const { app } = harness({}, [{ ...existing, parameters: "not-an-object" }]);

      const updated = await app.patch({
        id: "monitor-1",
        projectId: "project-1",
        changes: { name: "Renamed" },
      });

      expect(updated.parameters).toEqual({});
    });
  });

  describe("when a partial update names only the check type", () => {
    /** @scenario "A new check type is held to the settings the monitor keeps" */
    it("refuses a type the stored settings do not fit and keeps the monitor", async () => {
      const { app, repository } = harness({}, [
        { ...existing, parameters: { model: "openai/gpt-5-mini", categories: "billing" } },
      ]);

      await expect(
        app.patch({
          id: "monitor-1",
          projectId: "project-1",
          changes: { checkType: "langevals/llm_category" },
        }),
      ).rejects.toMatchObject({ code: "monitor_check_settings_invalid" });
      await expect(
        repository.findById({ id: "monitor-1", projectId: "project-1" }),
      ).resolves.toMatchObject({ checkType: "langevals/llm_boolean" });
    });
  });

  describe("when the project has no such monitor", () => {
    it("refuses a partial update by name and writes nothing", async () => {
      const { app, repository } = harness();

      await expect(
        app.patch({ id: "ghost", projectId: "project-1", changes: { name: "Renamed" } }),
      ).rejects.toBeInstanceOf(MonitorNotFoundError);
      await expect(
        repository.findById({ id: "monitor-1", projectId: "project-1" }),
      ).resolves.toMatchObject({ name: "Toxicity Monitor" });
    });

    it("refuses a toggle by name and never toggles", async () => {
      const { app, repository } = harness();

      await expect(
        app.toggle({ id: "ghost", projectId: "project-1", enabled: false }),
      ).rejects.toMatchObject({ code: "monitor_not_found" });
      await expect(
        repository.findById({ id: "monitor-1", projectId: "project-1" }),
      ).resolves.toMatchObject({ enabled: true });
    });

    it("refuses a delete by name and never deletes", async () => {
      const { app, repository } = harness();

      await expect(app.delete({ id: "ghost", projectId: "project-1" })).rejects.toMatchObject({
        code: "monitor_not_found",
      });
      await expect(repository.findAll({ projectId: "project-1" })).resolves.toHaveLength(1);
    });
  });

  describe("when the project does have the monitor", () => {
    it("toggles it and reports the write happened", async () => {
      const { app, repository } = harness();

      await expect(
        app.toggle({ id: "monitor-1", projectId: "project-1", enabled: false }),
      ).resolves.toEqual({ success: true });
      await expect(
        repository.findById({ id: "monitor-1", projectId: "project-1" }),
      ).resolves.toMatchObject({ enabled: false });
    });

    it("deletes it and reports the write happened", async () => {
      const { app, repository } = harness();

      await expect(app.delete({ id: "monitor-1", projectId: "project-1" })).resolves.toEqual({
        success: true,
      });
      await expect(repository.findAll({ projectId: "project-1" })).resolves.toEqual([]);
    });
  });

  describe("when a check names something that cannot run", () => {
    const update = {
      id: existing.id,
      projectId: existing.projectId,
      name: existing.name,
      executionMode: "ON_MESSAGE" as const,
      preconditions: [],
      mappings: null,
      sample: 1,
    };

    it("names the check type as the reason", () => {
      expect(() =>
        assertMonitorCheckRunnable({ checkType: "langevals/not_a_thing", parameters: {} }),
      ).toThrow(expect.objectContaining({ code: "monitor_check_type_unknown" }));
    });

    it("names the settings when they do not match the evaluator's schema", () => {
      expect(() =>
        assertMonitorCheckRunnable({
          checkType: "langevals/llm_boolean",
          parameters: { model: 42 },
        }),
      ).toThrow(expect.objectContaining({ code: "monitor_check_settings_invalid" }));
    });

    /** @scenario "A check no run can use is refused by every save" */
    it("refuses a full save with it and keeps the monitor as it was", async () => {
      const { app, repository } = harness();

      await expect(
        app.update({ ...update, checkType: "langevals/not_a_thing", parameters: {} }),
      ).rejects.toMatchObject({ code: "monitor_check_type_unknown" });
      await expect(
        repository.findById({ id: existing.id, projectId: existing.projectId }),
      ).resolves.toMatchObject({ checkType: existing.checkType });
    });
  });

  describe("when a check carries its settings elsewhere", () => {
    it.each(["workflow", "code/my-check", "custom/my-check"])(
      "accepts %s on its type alone",
      (checkType) => {
        expect(() =>
          assertMonitorCheckRunnable({ checkType, parameters: undefined }),
        ).not.toThrow();
      },
    );

    /** @scenario "A deterministic evaluation saves with the check type langwatch/query" */
    it("accepts the deterministic query engine on its type alone", () => {
      expect(() =>
        assertMonitorCheckRunnable({
          checkType: "langwatch/query",
          parameters: { resultType: "matched", column: "matched", failOnMatch: true },
        }),
      ).not.toThrow();
    });

    /** @scenario "A deterministic evaluation saves with the check type langwatch/query" */
    it("accepts the empty parameters the editor saves, the settings being on the evaluator", () => {
      expect(() =>
        assertMonitorCheckRunnable({ checkType: "langwatch/query", parameters: {} }),
      ).not.toThrow();
    });
  });

  describe("when an evaluation with no mapping is written", () => {
    const unmapped = { ...existing, mappings: null };

    /** @scenario "Null mappings stay null when an evaluation is written" */
    it("keeps it unmapped through a patch that does not name it and a copy", async () => {
      const { app } = harness(
        {
          replication: new FakeMonitorReplication({ id: "evaluator-copied", workflowId: null }),
          evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator-copied"]),
        },
        [unmapped],
      );

      const patched = await app.patch({
        id: "monitor-1",
        projectId: "project-1",
        changes: { name: "Renamed" },
      });
      const copy = await app.copy({
        monitorId: "monitor-1",
        sourceProjectId: "project-1",
        targetProjectId: "project-2",
        actor: { id: "user-1" },
      });

      expect(patched).toMatchObject({ name: "Renamed", mappings: null });
      expect(copy.mappings).toBeNull();
    });
  });

  describe("when a monitor is copied into another project", () => {
    const copy = {
      monitorId: "monitor-1",
      sourceProjectId: "project-1",
      targetProjectId: "project-2",
      actor: { id: "user-1" },
    };

    it("refuses when the caller cannot manage evaluations in the source project", async () => {
      const hasProjectPermission = vi.fn(async () => false);
      const { app } = harness({
        permissions: createApiFixture<AuthzApi>({ hasProjectPermission }),
      });

      await expect(app.copy(copy)).rejects.toMatchObject({
        code: "monitor_source_project_forbidden",
      });
      expect(hasProjectPermission).toHaveBeenCalledWith({
        userId: "user-1",
        projectId: "project-1",
        permission: "evaluations:manage",
      });
    });

    it("copies the evaluator first and points the replica at the copy, disabled", async () => {
      const replication = new FakeMonitorReplication({
        id: "evaluator-copied",
        workflowId: "workflow-copied",
      });
      const { app } = harness({
        replication,
        evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator-copied"]),
      });

      const replica = await app.copy(copy);

      expect(replication.copies).toEqual([
        {
          evaluatorId: "evaluator-1",
          sourceProjectId: "project-1",
          targetProjectId: "project-2",
        },
      ]);
      expect(replica).toMatchObject({
        id: expect.any(String),
        projectId: "project-2",
        evaluatorId: "evaluator-copied",
        enabled: false,
        experimentId: null,
      });
    });

    /** @scenario "Copying a monitor records the user who copied it as the replica's creator" */
    it("records no creator when the copy names no writer, as for an API key", async () => {
      const { app } = harness({
        replication: new FakeMonitorReplication({ id: "evaluator-copied", workflowId: null }),
        evaluators: new FakeMonitorEvaluators(["evaluator-1", "evaluator-copied"]),
      });

      const replica = await app.copy(copy);

      expect(replica.createdById).toBeNull();
      await expect(app.copy({ ...copy, actorId: "user-1" })).resolves.toMatchObject({
        createdById: "user-1",
      });
    });

    it("rolls the copied evaluator and its workflow back when the replica cannot be written", async () => {
      const replication = new FakeMonitorReplication({
        id: "evaluator-copied",
        workflowId: "workflow-copied",
      });
      // The copied evaluator is not one the target project holds, so writing
      // the replica refuses and everything this copy created is undone.
      const evaluators = new FakeMonitorEvaluators(["evaluator-1"]);
      const { app } = harness({ replication, evaluators });

      await expect(app.copy(copy)).rejects.toMatchObject({ code: "evaluator_not_found" });
      expect(evaluators.archived).toEqual([{ id: "evaluator-copied", projectId: "project-2" }]);
      expect(replication.deletedWorkflows).toEqual([
        { workflowId: "workflow-copied", projectId: "project-2" },
      ]);
    });
  });
});
