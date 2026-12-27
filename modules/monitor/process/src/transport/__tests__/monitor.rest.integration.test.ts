/**
 * @vitest-environment node
 * The `/api/monitors` family: the paths it answers at, the shapes it publishes
 * and the statuses its refusals carry.
 */
import {
  MONITOR_QUERY_REFUSED_CAUSE,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { createMonitorsRest } from "../monitor.rest.ts";
import { errorCodeOf, mountMonitorRest, TEST_PROJECT } from "./monitor-rest.harness.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");

const seeded: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: TEST_PROJECT.id,
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Toxicity Monitor",
  slug: "toxicity-monitor-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: { model: "openai/gpt-5-mini" },
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};

const create = {
  name: "Toxicity Monitor",
  checkType: "langevals/llm_boolean",
  parameters: { model: "openai/gpt-5-mini" },
  mappings: {},
  evaluatorId: "evaluator-1",
};

describe("the monitors REST family", () => {
  describe("when the project's monitors are listed", () => {
    it("answers each one with its own platform link", async () => {
      const api = mountMonitorRest({ seed: [seeded] });

      const response = await api.get("/api/monitors");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual([
        {
          id: "monitor-1",
          name: "Toxicity Monitor",
          slug: "toxicity-monitor-tor-1",
          checkType: "langevals/llm_boolean",
          enabled: true,
          executionMode: "ON_MESSAGE",
          sample: 1,
          level: "trace",
          evaluatorId: "evaluator-1",
          preconditions: [],
          parameters: { model: "openai/gpt-5-mini" },
          mappings: { mapping: {}, expansions: [] },
          threadIdleTimeout: null,
          createdAt: "2026-08-24T00:00:00.000Z",
          updatedAt: "2026-08-24T00:00:00.000Z",
          autoPausedAt: null,
          autoPausedReason: null,
          autoPausedCause: null,
          evaluatorLabel: null,
          createdById: null,
          updatedById: null,
          query: null,
          endRule: null,
          schedule: null,
          dailyCapUsd: null,
          cappedUntil: null,
          matchPlan: null,
          platformUrl: "https://app.langwatch.test/project-one/online-evaluations/monitor-1",
        },
      ]);
    });

    /** @scenario "The REST API shows why a monitor paused itself" */
    it.each([
      {
        reason: "95% of evaluations failed in the last hour (114 of 120)",
        cause: "evaluator_free_evals_used_up",
      },
      {
        reason:
          "This online evaluation reads trace output, which your privacy settings hide from online evaluations.",
        cause: MONITOR_QUERY_REFUSED_CAUSE,
      },
    ])("answers when a monitor paused itself, and why: $cause", async ({ reason, cause }) => {
      const api = mountMonitorRest({
        seed: [
          {
            ...seeded,
            enabled: false,
            autoPausedAt: new Date("2026-08-24T01:00:00.000Z"),
            autoPausedReason: reason,
            autoPausedCause: cause,
          },
        ],
      });

      const response = await api.get("/api/monitors/monitor-1");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        id: "monitor-1",
        enabled: false,
        autoPausedAt: "2026-08-24T01:00:00.000Z",
        autoPausedReason: reason,
        autoPausedCause: cause,
      });
    });

    it("answers at the dated namespace, at latest, and under /api/v1", async () => {
      const api = mountMonitorRest({ seed: [seeded] });

      for (const path of [
        "/api/monitors",
        "/api/monitors/2026-08-07",
        "/api/monitors/latest",
        "/api/v1/monitors",
        "/api/v1/monitors/2026-08-07",
        "/api/v1/monitors/latest",
      ]) {
        const response = await api.get(path);

        expect([path, response.status]).toEqual([path, 200]);
      }
    });
  });

  describe("when a create names an evaluator", () => {
    /** @scenario Creating a monitor with an evaluator succeeds */
    it("answers 201 with the evaluator still attached, in the credential's project", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", create);

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        name: "Toxicity Monitor",
        evaluatorId: "evaluator-1",
      });
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toHaveLength(1);
    });

    it("fills the defaults the wire contract promises for an unmentioned field", async () => {
      const api = mountMonitorRest();

      await api.post("/api/monitors", {
        name: "Bare",
        checkType: "langevals/llm_boolean",
        mappings: {},
        evaluatorId: "evaluator-1",
      });

      const [written] = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(written).toMatchObject({
        executionMode: "ON_MESSAGE",
        preconditions: [],
        parameters: {},
        sample: 1,
        level: "trace",
      });
    });

    it("accepts a monitor that names no mappings, as main did", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", {
        name: "Unmapped",
        checkType: "langevals/llm_boolean",
        evaluatorId: "evaluator-1",
      });

      expect(response.status).toBe(201);
      const [written] = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(written?.mappings).toEqual({ mapping: {}, expansions: [] });
    });

    it("stores preconditions a run can apply, and lists them back", async () => {
      const api = mountMonitorRest();
      const preconditions = [
        { field: "input", rule: "contains", value: "hi" },
        { field: "metadata.value", key: "plan", rule: "is", value: "pro" },
      ];

      const response = await api.post("/api/monitors", {
        name: "Gated",
        checkType: "langevals/llm_boolean",
        evaluatorId: "evaluator-1",
        preconditions,
      });

      expect(response.status).toBe(201);
      const listed = await api.get("/api/monitors");
      expect(listed.status).toBe(200);
      const [written] = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(written?.preconditions).toEqual(preconditions);
    });

    /** @scenario "A precondition list with one invalid element is refused on write, naming the element" */
    it("refuses a precondition list with one invalid element, naming it, and writes nothing", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", {
        name: "Loose",
        checkType: "langevals/llm_boolean",
        evaluatorId: "evaluator-1",
        preconditions: [
          { field: "input", rule: "contains", value: "hi" },
          { field: "input", rule: "starts_with", value: "hi" },
        ],
      });

      expect(response.status).toBe(422);
      const body: {
        code?: string;
        meta?: { fields?: string[]; reasons?: { message?: string }[] };
      } = await response.json();
      expect(body.code).toBe("validation_error");
      expect(body.meta?.fields).toEqual(["preconditions.1.rule"]);
      expect(body.meta?.reasons?.[0]?.message).toContain("Precondition 1");
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });

    it("refuses the same element on an update and leaves the monitor as it was", async () => {
      const api = mountMonitorRest({ seed: [seeded] });

      const response = await api.patch("/api/monitors/monitor-1", {
        preconditions: [{ field: "spans.media", rule: "contains", value: "image" }],
      });

      expect(response.status).toBe(422);
      await expect(errorCodeOf(response)).resolves.toBe("validation_error");
      const [stored] = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(stored?.preconditions).toEqual([]);
    });
  });

  describe("when a create says whether it starts switched on", () => {
    /** @scenario "The REST API creates a monitor switched off" */
    it.each([
      { sent: { enabled: false }, stored: false },
      { sent: {}, stored: true },
    ])("stores enabled $stored for $sent", async ({ sent, stored }) => {
      const api = mountMonitorRest();

      const response = await api.post("/api/v1/monitors", { ...create, ...sent });

      expect(response.status).toBe(201);
      const body: { id: string } = await response.json();
      expect(body).toMatchObject({ enabled: stored });
      const read = await api.get(`/api/v1/monitors/${body.id}`);
      await expect(read.json()).resolves.toMatchObject({ enabled: stored });
    });
  });

  describe("when a write names a check no run can use", () => {
    const refusals = [
      { changes: { checkType: "langevals/not_a_thing" }, code: "monitor_check_type_unknown" },
      { changes: { parameters: { model: 42 } }, code: "monitor_check_settings_invalid" },
    ];

    /** @scenario "A check no run can use is refused by every save" */
    it.each(refusals)("refuses a create with $code and writes nothing", async (refusal) => {
      const api = mountMonitorRest();

      const response = await api.post("/api/v1/monitors", { ...create, ...refusal.changes });

      expect(response.status).toBe(400);
      await expect(errorCodeOf(response)).resolves.toBe(refusal.code);
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });

    /** @scenario "A check no run can use is refused by every save" */
    it.each(refusals)("refuses an update with $code and keeps the monitor", async (refusal) => {
      const api = mountMonitorRest({ seed: [seeded] });

      const response = await api.patch("/api/v1/monitors/monitor-1", refusal.changes);

      expect(response.status).toBe(400);
      await expect(errorCodeOf(response)).resolves.toBe(refusal.code);
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toMatchObject([
        { checkType: seeded.checkType, parameters: seeded.parameters },
      ]);
    });

    /** @scenario "An older monitor whose check no run can use stays editable" */
    it("renames a stored monitor whose check type is gone", async () => {
      const api = mountMonitorRest({ seed: [{ ...seeded, checkType: "langevals/not_a_thing" }] });

      const response = await api.patch("/api/v1/monitors/monitor-1", { name: "Renamed" });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        name: "Renamed",
        checkType: "langevals/not_a_thing",
      });
    });
  });

  describe("when the application refuses a write", () => {
    /** @scenario Creating a monitor without an evaluator is rejected */
    it("answers with the refusal's own status and code, not a 500", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", {
        name: "No evaluator",
        checkType: "langevals/llm_boolean",
        mappings: {},
      });

      expect(response.status).toBe(400);
      await expect(errorCodeOf(response)).resolves.toBe("monitor_evaluator_required");
    });

    /** @scenario Removing the evaluator from a monitor is rejected */
    it("carries the same refusal out of a partial update", async () => {
      const api = mountMonitorRest({ seed: [seeded] });

      const response = await api.patch("/api/monitors/monitor-1", {
        mappings: {},
        evaluatorId: null,
      });

      expect(response.status).toBe(400);
      await expect(errorCodeOf(response)).resolves.toBe("monitor_evaluator_required");
    });
  });

  describe("when a monitor is switched off and on again", () => {
    /** @scenario "Switching a monitor off and on keeps its slug" */
    it("answers with the slug its creation gave it", async () => {
      const api = mountMonitorRest();
      const created = await api.post("/api/monitors", create);
      const { id, slug }: { id: string; slug: string } = await created.json();

      const off = await api.patch(`/api/monitors/${id}`, { enabled: false });
      const on = await api.patch(`/api/monitors/${id}`, { enabled: true });

      await expect(off.json()).resolves.toMatchObject({ enabled: false, slug });
      await expect(on.json()).resolves.toMatchObject({ enabled: true, slug });
      await api.post(`/api/monitors/${id}/toggle`, { enabled: false });
      await expect(
        api.repository.findById({ id, projectId: TEST_PROJECT.id }),
      ).resolves.toMatchObject({ enabled: false, slug });
    });
  });

  describe("when a legacy monitor carries no evaluator", () => {
    /** @scenario Updating other fields of a legacy monitor without an evaluator still works */
    it("renames it and answers with a null evaluatorId", async () => {
      const api = mountMonitorRest({
        seed: [{ ...seeded, id: "monitor-legacy", evaluatorId: null }],
      });

      const response = await api.patch("/api/monitors/monitor-legacy", {
        mappings: {},
        name: "Legacy Check Renamed",
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        name: "Legacy Check Renamed",
        evaluatorId: null,
      });
    });
  });

  describe("when the evaluator carries its own settings", () => {
    const blocklist = (competitors: string[]) => ({
      evaluatorType: "langevals/competitor_blocklist",
      settings: { competitors },
    });
    const evaluatorConfigs = {
      "evaluator-1": blocklist(["Acme"]),
      "evaluator-2": blocklist(["Initech"]),
    };
    const blocklistCreate = (parameters?: Record<string, unknown>) => ({
      ...create,
      checkType: "langevals/competitor_blocklist",
      ...(parameters === undefined ? {} : { parameters }),
    });
    const refusal = async (response: Response) => {
      const body: { code?: string; meta?: { evaluatorId?: string } } = await response.json();

      return { status: response.status, code: body.code, evaluatorId: body.meta?.evaluatorId };
    };

    it("refuses a create whose parameters would never run", async () => {
      const api = mountMonitorRest({ evaluatorConfigs });

      const response = await api.post(
        "/api/monitors",
        blocklistCreate({ competitors: ["Globex"] }),
      );

      await expect(refusal(response)).resolves.toEqual({
        status: 422,
        code: "monitor_parameters_unused",
        evaluatorId: "evaluator-1",
      });
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toHaveLength(0);
    });

    it("accepts parameters that repeat the evaluator's settings", async () => {
      const api = mountMonitorRest({ evaluatorConfigs });

      const response = await api.post("/api/monitors", blocklistCreate({ competitors: ["Acme"] }));

      expect(response.status).toBe(201);
    });

    it("accepts a create without parameters", async () => {
      const api = mountMonitorRest({ evaluatorConfigs });

      const response = await api.post("/api/monitors", blocklistCreate({}));

      expect(response.status).toBe(201);
    });

    it("refuses an update whose parameters would never run", async () => {
      const api = mountMonitorRest({
        evaluatorConfigs,
        seed: [{ ...seeded, parameters: {} }],
      });

      const response = await api.patch("/api/monitors/monitor-1", {
        parameters: { competitors: ["Globex"] },
      });

      await expect(refusal(response)).resolves.toEqual({
        status: 422,
        code: "monitor_parameters_unused",
        evaluatorId: "evaluator-1",
      });
      await expect(
        api.repository.findById({ id: "monitor-1", projectId: TEST_PROJECT.id }),
      ).resolves.toMatchObject({ parameters: {} });
    });

    it("checks the parameters against the evaluator the update moves to", async () => {
      const api = mountMonitorRest({ evaluatorConfigs, seed: [{ ...seeded, parameters: {} }] });

      const response = await api.patch("/api/monitors/monitor-1", {
        evaluatorId: "evaluator-2",
        parameters: { competitors: ["Acme"] },
      });

      await expect(refusal(response)).resolves.toMatchObject({
        status: 422,
        evaluatorId: "evaluator-2",
      });
    });

    it("refuses a move that would leave the stored parameters unused", async () => {
      const api = mountMonitorRest({
        evaluatorConfigs,
        seed: [{ ...seeded, parameters: { competitors: ["Acme"] } }],
      });

      const response = await api.patch("/api/monitors/monitor-1", { evaluatorId: "evaluator-2" });

      await expect(refusal(response)).resolves.toEqual({
        status: 422,
        code: "monitor_parameters_unused",
        evaluatorId: "evaluator-2",
      });
      await expect(
        api.repository.findById({ id: "monitor-1", projectId: TEST_PROJECT.id }),
      ).resolves.toMatchObject({ evaluatorId: "evaluator-1" });
    });

    /** @scenario "A move that keeps settings the new evaluator cannot use says how to fix it" */
    it("says how to clear stored parameters that do not fit the new evaluator", async () => {
      const api = mountMonitorRest({
        evaluatorConfigs,
        seed: [{ ...seeded, parameters: { competitors: "Acme" } }],
      });

      const response = await api.patch("/api/monitors/monitor-1", {
        evaluatorId: "evaluator-2",
        checkType: "langevals/competitor_blocklist",
      });

      await expect(refusal(response)).resolves.toEqual({
        status: 422,
        code: "monitor_parameters_unused",
        evaluatorId: "evaluator-2",
      });
    });

    it("accepts a move that clears the parameters", async () => {
      const api = mountMonitorRest({
        evaluatorConfigs,
        seed: [{ ...seeded, parameters: { competitors: ["Acme"] } }],
      });

      const response = await api.patch("/api/monitors/monitor-1", {
        evaluatorId: "evaluator-2",
        parameters: {},
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        evaluatorId: "evaluator-2",
        parameters: {},
      });
    });

    it("renames a monitor whose stored parameters predate the refusal", async () => {
      const api = mountMonitorRest({
        evaluatorConfigs,
        seed: [{ ...seeded, parameters: { competitors: ["Globex"] } }],
      });

      const response = await api.patch("/api/monitors/monitor-1", { name: "Renamed" });

      expect(response.status).toBe(200);
    });

    describe("when the settings sit at the top of the config", () => {
      const topLevel = {
        "evaluator-1": { evaluatorType: "langevals/llm_boolean", prompt: "Polite?" },
      };
      const createOverTopLevelPrompt = (api: ReturnType<typeof mountMonitorRest>) =>
        api.post("/api/monitors", { ...create, parameters: { prompt: "Rude?" } });

      it("refuses parameters over a prompt the runner recovers", async () => {
        const api = mountMonitorRest({ evaluatorConfigs: topLevel });

        const response = await createOverTopLevelPrompt(api);

        await expect(refusal(response)).resolves.toMatchObject({
          status: 422,
          code: "monitor_parameters_unused",
        });
      });

      it("accepts them once the operator has rolled the recovery back", async () => {
        const api = mountMonitorRest({ evaluatorConfigs: topLevel });
        api.recoverySwitch.recoveryDisabled = true;

        const response = await createOverTopLevelPrompt(api);

        expect(response.status).toBe(201);
        await expect(response.json()).resolves.toMatchObject({ parameters: { prompt: "Rude?" } });
      });
    });
  });

  describe("when a monitor without an evaluator is given parameters", () => {
    it("stores them, since they are what runs", async () => {
      const api = mountMonitorRest({
        evaluatorConfigs: { "evaluator-1": { evaluatorType: "x", settings: { a: 1 } } },
        seed: [{ ...seeded, id: "monitor-legacy", evaluatorId: null }],
      });

      const response = await api.patch("/api/monitors/monitor-legacy", {
        parameters: { competitors: ["Globex"] },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        parameters: { competitors: ["Globex"] },
      });
    });
  });

  describe("when the project has no such monitor", () => {
    it("answers 404 on the read", async () => {
      const api = mountMonitorRest();

      const response = await api.get("/api/monitors/ghost");

      expect(response.status).toBe(404);
      await expect(errorCodeOf(response)).resolves.toBe("monitor_not_found");
    });

    it("answers 404 on a partial update, a toggle and a delete", async () => {
      const api = mountMonitorRest();

      const patched = await api.patch("/api/monitors/ghost", { mappings: {}, name: "Whatever" });
      expect(patched.status).toBe(404);

      const toggled = await api.post("/api/monitors/ghost/toggle", { enabled: true });
      expect(toggled.status).toBe(404);

      const removed = await api.delete("/api/monitors/ghost");
      expect(removed.status).toBe(404);
    });
  });

  describe("when a toggle or a delete lands", () => {
    it("answers the identifier and the new state", async () => {
      const api = mountMonitorRest({ seed: [seeded] });

      const toggled = await api.post("/api/monitors/monitor-1/toggle", { enabled: false });
      expect(toggled.status).toBe(200);
      await expect(toggled.json()).resolves.toEqual({ id: "monitor-1", enabled: false });
      await expect(
        api.repository.findById({ id: "monitor-1", projectId: TEST_PROJECT.id }),
      ).resolves.toMatchObject({ enabled: false });

      const removed = await api.delete("/api/monitors/monitor-1");
      expect(removed.status).toBe(200);
      await expect(removed.json()).resolves.toEqual({ id: "monitor-1", deleted: true });
    });
  });

  describe("when the request body does not match the schema", () => {
    it("refuses a create with no name before the application is touched", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", {
        checkType: "langevals/llm_boolean",
        mappings: {},
      });

      expect(response.status).toBe(422);
      await expect(errorCodeOf(response)).resolves.toBe("validation_error");
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });

    /** @scenario A REST monitor mapping the evaluation runtime cannot read is refused */
    it("refuses a mapping the evaluation runtime cannot read, naming the field", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", {
        ...create,
        mappings: { mapping: { input: { key: "input", source: "trace" } }, expansions: [] },
      });

      expect(response.status).toBe(422);
      const body: {
        code?: string;
        meta?: { fields?: string[]; reasons?: { message?: string }[] };
      } = await response.json();
      expect(body.code).toBe("validation_error");
      expect(body.meta?.fields).toEqual(["mappings.mapping.input"]);
      expect(body.meta?.reasons?.[0]?.message).toContain("Trace sources: trace_id");
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });

    /** @scenario A REST monitor mapping in the runtime's shape is accepted */
    it("creates a monitor whose mappings are in the runtime's shape", async () => {
      const api = mountMonitorRest();
      const mappings = {
        mapping: { input: { source: "input" }, output: { source: "output" } },
        expansions: [],
      };

      const response = await api.post("/api/monitors", { ...create, mappings });

      expect(response.status).toBe(201);
      const [written] = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(written?.mappings).toEqual(mappings);
    });

    it("refuses a sample outside the zero-to-one range", async () => {
      const api = mountMonitorRest();

      const response = await api.post("/api/monitors", { ...create, sample: 2 });

      expect(response.status).toBe(422);
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });
  });
});

describe("the routes that can start evaluator runs", () => {
  it("declares turning templates on, create, update and toggle as spending, so a staff session needs spend approval", () => {
    const spending = createMonitorsRest()
      .router()
      .routes.filter((route) => route.spends)
      .map((route) => route.operation);

    expect(spending).toEqual([
      "postApiMonitorsTemplatesApply",
      "postApiMonitors",
      "patchApiMonitorsById",
      "postApiMonitorsByIdToggle",
    ]);
  });
});
