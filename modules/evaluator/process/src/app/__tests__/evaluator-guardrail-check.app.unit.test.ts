/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-guardrail-check.feature
 */
import type { Evaluator } from "@langwatch/evaluator-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { describe, expect, it, vi } from "vitest";

import { setup } from "./evaluator-workflow-version.fixture.ts";
import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const copyProjectId = "project-2";
const ada = { type: "user", id: "user_ada" } as const;
const SOURCE = "evaluator_source";

type Check = Readonly<{ type: "evaluator" | "code"; config: Record<string, unknown> }>;

const builtIn = (evaluatorType: string, settings: Record<string, unknown> = {}): Check => ({
  type: "evaluator",
  config: { evaluatorType, settings },
});
const codeTaking = (...inputs: string[]): Check => ({
  type: "code",
  config: {
    code: `class Code:\n    def __call__(self, ${inputs.join(", ")}):\n        return {"passed": True}\n`,
    inputs: inputs.map((identifier) => ({ identifier, type: "str" })),
    outputs: [{ identifier: "passed", type: "bool" }],
  },
});
const judgeOn = (model: string, prompt = "Is {{output}} polite?"): Check =>
  builtIn("langevals/llm_boolean", { model, prompt });
const DECISION_MODEL = "langwatch/instant-evals";
const TEXT_RULES = builtIn("langevals/basic", {
  rules: [{ field: "output", rule: "contains", value: "refund" }],
});

type App = ReturnType<typeof createEvaluatorTestApp>["app"];

/** The app beside a gateway that names a guardrail for each evaluator listed, and counts asks. */
function appWithGuardrailsOn(stopped: readonly string[] = []) {
  const asked = vi.fn<GatewayApi["findGuardrailsStoppedBy"]>(
    async ({ evaluator }: { evaluator: Evaluator }) =>
      stopped.includes(evaluator.id) ? [{ id: "guardrail_1", name: "Block refunds" }] : [],
  );
  const { app } = createEvaluatorTestApp({ guardrails: { findGuardrailsStoppedBy: asked } });
  return { app, asked };
}

const create = (app: App, check: Check) =>
  app.create({ id: SOURCE, projectId, name: "Check", ...check, caller: ada });
const save = (app: App, check: Partial<Check> & { name?: string }) =>
  app.update({ id: SOURCE, projectId, data: check, caller: ada });
const copyAs = (app: App, newEvaluatorId: string) =>
  app.copy({
    evaluatorId: SOURCE,
    sourceProjectId: projectId,
    projectId: copyProjectId,
    newEvaluatorId,
    actorId: ada.id,
  });
const stored = async (app: App, id = SOURCE, inProject = projectId) => {
  const { type, config, version } = await app.getById({ id, projectId: inProject });
  return { type, config, version };
};

describe("Feature: A write of an evaluator keeps the gateway guardrails that run it", () => {
  describe("given a guardrail the save would stop", () => {
    /** @scenario "A save that stops a guardrail is refused" */
    it.each([
      { name: "text rules as code", before: TEXT_RULES, after: codeTaking("input", "output") },
      {
        name: "PII detection as code",
        before: builtIn("presidio/pii_detection"),
        after: codeTaking("input", "output"),
      },
      {
        name: "text rules as an exact match",
        before: TEXT_RULES,
        after: builtIn("langevals/exact_match"),
      },
      {
        name: "code as code that takes more",
        before: codeTaking("input"),
        after: codeTaking("input", "output"),
      },
      {
        name: "a decision model as an LLM judge",
        before: judgeOn(DECISION_MODEL),
        after: judgeOn("openai/gpt-6-luna"),
      },
      {
        name: "a decision model whose prompt reads more",
        before: judgeOn(DECISION_MODEL),
        after: judgeOn(DECISION_MODEL, "Does {{output}} follow {{policy}}?"),
      },
    ])("refuses $name, naming the guardrail", async ({ before, after }) => {
      const { app, asked } = appWithGuardrailsOn([SOURCE]);
      await create(app, before);
      const saved = await stored(app);

      await expect(save(app, after)).rejects.toMatchObject({
        code: "evaluator_guardrails_stopped",
        meta: { evaluatorId: SOURCE, guardrails: ["Block refunds"] },
      });

      expect(asked.mock.calls[0]?.[0].evaluator).toMatchObject({ id: SOURCE, projectId, ...after });
      expect(await stored(app)).toEqual(saved);
      const { versions } = await app.listVersions({ projectId, evaluatorId: SOURCE });
      expect(versions).toHaveLength(1);
    });
  });

  describe("given a save that is only checked", () => {
    /** @scenario "A save can be asked about before anything is written" */
    it("refuses it as the save would be, and writes nothing either way", async () => {
      const { app, asked } = appWithGuardrailsOn([SOURCE]);
      await create(app, TEXT_RULES);
      const saved = await stored(app);
      const checked = { id: SOURCE, projectId, data: codeTaking("input", "output"), caller: ada };

      await expect(app.checkUpdate(checked)).rejects.toMatchObject({
        code: "evaluator_guardrails_stopped",
        meta: { evaluatorId: SOURCE, guardrails: ["Block refunds"] },
      });
      asked.mockResolvedValue([]);
      await expect(app.checkUpdate(checked)).resolves.toBeUndefined();

      expect(await stored(app)).toEqual(saved);
    });
  });

  describe("given an older version that is code", () => {
    /** Text rules saved over code that the guardrail could not run. */
    const savedOverCode = async () => {
      const { app, asked } = appWithGuardrailsOn([SOURCE]);
      await create(app, codeTaking("input", "output"));
      asked.mockResolvedValueOnce([]);
      await save(app, TEXT_RULES);
      return { app, asked };
    };

    /** @scenario "A restore that stops a guardrail is refused" */
    it("refuses to restore it and adds no version", async () => {
      const { app } = await savedOverCode();

      await expect(
        app.restoreVersion({ projectId, evaluatorId: SOURCE, version: 1, caller: ada }),
      ).rejects.toMatchObject({ code: "evaluator_guardrails_stopped" });
      expect(await stored(app)).toMatchObject({ ...TEXT_RULES, version: 2 });
    });

    /** @scenario "A card is not shown for a change that would stop a guardrail" */
    it("refuses what a card would ask about, for a save and for a restore", async () => {
      const { app, asked } = await savedOverCode();
      const change = { id: SOURCE, projectId, data: codeTaking("input", "output") };
      const older = { projectId, evaluatorId: SOURCE, version: 1 };
      const stops = { code: "evaluator_guardrails_stopped" };

      await expect(app.previewUpdate(change)).rejects.toMatchObject(stops);
      await expect(app.previewRestore(older)).rejects.toMatchObject(stops);
      asked.mockResolvedValue([]);
      await expect(app.previewUpdate(change)).resolves.toBeDefined();
      await expect(app.previewRestore(older)).resolves.toBeDefined();

      expect(await stored(app)).toMatchObject({ ...TEXT_RULES, version: 2 });
    });
  });

  describe("given a workflow evaluator that was pinned to a version", () => {
    /** @scenario "A restore asks about the workflow version it brings back" */
    it("asks the gateway about the pinned version", async () => {
      const asked = vi.fn<GatewayApi["findGuardrailsStoppedBy"]>(async () => []);
      const { app, createPinned } = setup({ guardrails: { findGuardrailsStoppedBy: asked } });
      const { id, workflowVersionId, version } = await createPinned();
      await app.followLatestWorkflowVersion({ id, projectId, caller: ada });

      await app.restoreVersion({ projectId, evaluatorId: id, version: version!, caller: ada });

      expect(workflowVersionId).toBe("workflow_1_v1");
      expect(asked.mock.lastCall?.[0].evaluator).toMatchObject({ id, workflowVersionId });
    });

    const refused = { code: "evaluator_guardrails_stopped" };
    const stopping = () =>
      vi.fn<GatewayApi["findGuardrailsStoppedBy"]>(async () => [
        { id: "guardrail_1", name: "Block refunds" },
      ]);

    /** @scenario "Pinning a workflow version that stops a guardrail is refused" */
    it("refuses the pin and keeps following the workflow", async () => {
      const asked = stopping();
      const { app, createEvaluator } = setup({ guardrails: { findGuardrailsStoppedBy: asked } });
      const { id } = await createEvaluator();
      const pin = () => app.useWorkflowVersion({ id, projectId, caller: ada });

      await expect(pin()).rejects.toMatchObject(refused);
      expect(asked.mock.lastCall?.[0].evaluator.workflowVersionId).toBe("workflow_1_v1");
      const { workflowVersionId } = await app.getById({ id, projectId });
      expect(workflowVersionId ?? null).toBeNull();

      asked.mockResolvedValue([]);
      await expect(pin()).resolves.toMatchObject({ workflowVersionId: "workflow_1_v1" });
    });

    /** @scenario "Following the latest workflow version is refused when it stops a guardrail" */
    it("refuses to unpin it and keeps the pinned version", async () => {
      const asked = vi.fn<GatewayApi["findGuardrailsStoppedBy"]>(async () => []);
      const { app, createPinned } = setup({ guardrails: { findGuardrailsStoppedBy: asked } });
      const { id, workflowVersionId, version } = await createPinned();
      asked.mockImplementation(stopping());

      await expect(
        app.followLatestWorkflowVersion({ id, projectId, caller: ada }),
      ).rejects.toMatchObject(refused);

      expect(asked.mock.lastCall?.[0].evaluator.workflowVersionId).toBeNull();
      const kept = await app.getById({ id, projectId });
      expect(kept).toMatchObject({ workflowVersionId, version });
    });
  });

  describe("given a new workflow version that requires one more input", () => {
    /** The gateway stops a guardrail once the evaluator it is asked about reads "answer". */
    async function versionToPublish() {
      const asked = vi.fn<GatewayApi["findGuardrailsStoppedBy"]>();
      const { app, store, createEvaluator } = setup({
        guardrails: {
          findGuardrailsStoppedBy: asked,
          listGuardrails: async () => [{ evaluatorId: "evaluator_workflow_1" }] as never,
        },
      });
      asked.mockImplementation(async ({ evaluator }) => {
        const { fields } = await app.describeFields({ evaluator });
        return fields.some(({ identifier }) => identifier === "answer")
          ? [{ id: "guardrail_1", name: "Block refunds" }]
          : [];
      });
      const { id } = await createEvaluator();
      const commit = (inputs: string[]) =>
        store.commit({ workflowId: "workflow_1", inputs, publish: false });
      const publish = (workflowVersionId: string, workflowId = "workflow_1") =>
        app.assertWorkflowPublishable({ projectId, workflowId, workflowVersionId });
      return { app, asked, id, commit, publish };
    }
    const refused = {
      code: "evaluator_guardrails_stopped",
      meta: { workflowId: "workflow_1", guardrails: ["Block refunds"] },
    };

    /** @scenario "Publishing a workflow version that stops a guardrail is refused" */
    it("refuses it for an evaluator that follows the workflow, and not one it can run", async () => {
      const { asked, id, commit, publish } = await versionToPublish();

      await expect(publish(commit(["question", "answer"]))).rejects.toMatchObject(refused);
      expect(asked.mock.lastCall?.[0]).toMatchObject({ evaluator: { id }, label: undefined });
      await expect(publish(commit(["question"]))).resolves.toBeUndefined();
    });

    /** @scenario "A publish asks about each label whose version follows the workflow" */
    it("refuses it for a label that follows, once the latest version is pinned", async () => {
      const { app, asked, id, commit, publish } = await versionToPublish();
      const label = "production";
      await app.assignLabel({ projectId, evaluatorId: id, label, version: 1, caller: ada });
      await app.useWorkflowVersion({ id, projectId, caller: ada });
      asked.mockClear();

      await expect(publish(commit(["question", "answer"]))).rejects.toMatchObject({
        ...refused,
        meta: { ...refused.meta, labels: [label] },
      });

      expect(asked.mock.calls.map(([input]) => input.label)).toEqual([label]);
    });

    /** @scenario "A publish that changes no evaluator asks nothing of the gateway" */
    it("asks nothing for a pinned evaluator or another workflow", async () => {
      const { app, asked, id, commit, publish } = await versionToPublish();
      const next = commit(["question", "answer"]);

      await publish("workflow_2_v1", "workflow_2");
      expect(asked).not.toHaveBeenCalled();
      await app.useWorkflowVersion({ id, projectId, caller: ada });
      asked.mockClear();
      await publish(next);

      expect(asked).not.toHaveBeenCalled();
    });
  });

  describe("given a workflow about to be unpublished", () => {
    /** @scenario "Unpublishing a workflow that a guardrail runs is refused, pinned or not" */
    it("refuses it while a guardrail runs an evaluator on it, pinned too", async () => {
      const asked = vi.fn<GatewayApi["findGuardrailsStoppedBy"]>(async () => []);
      const { app, createEvaluator } = setup({
        guardrails: {
          findGuardrailsStoppedBy: asked,
          listGuardrails: async () => [{ evaluatorId: "evaluator_workflow_1" }] as never,
        },
      });
      const { id } = await createEvaluator();
      const unpublish = (workflowId = "workflow_1") =>
        app.assertWorkflowUnpublishable({ projectId, workflowId });

      await expect(unpublish()).resolves.toBeUndefined();
      asked.mockResolvedValue([{ id: "guardrail_1", name: "Block refunds" }]);
      const refused = {
        code: "evaluator_guardrails_stopped",
        meta: { workflowId: "workflow_1", unpublishes: true, guardrails: ["Block refunds"] },
      };
      await expect(unpublish()).rejects.toMatchObject(refused);
      expect(asked.mock.lastCall?.[0]).toMatchObject({ evaluator: { id }, nothingRuns: true });

      asked.mockResolvedValue([]);
      await app.useWorkflowVersion({ id, projectId, caller: ada });
      asked.mockResolvedValue([{ id: "guardrail_1", name: "Block refunds" }]);
      await expect(unpublish()).rejects.toMatchObject(refused);
      await expect(unpublish("workflow_2")).resolves.toBeUndefined();
    });
  });

  describe("given guardrails that can run what is saved", () => {
    /** @scenario "A save the guardrails can run goes through" */
    it("saves the evaluator as code, with a new version", async () => {
      const { app, asked } = appWithGuardrailsOn();
      await create(app, TEXT_RULES);
      await save(app, codeTaking("output"));

      expect(asked).toHaveBeenCalledOnce();
      expect(await stored(app)).toMatchObject({ type: "code", version: 2 });
    });

    /** @scenario "A save that changes nothing a guardrail runs asks nothing of the gateway" */
    it("does not ask for a new name, or the type and config it has", async () => {
      const { app, asked } = appWithGuardrailsOn([SOURCE]);
      await create(app, TEXT_RULES);
      await save(app, TEXT_RULES);
      await save(app, { name: "Renamed" });

      expect(asked).not.toHaveBeenCalled();
      await expect(app.getById({ id: SOURCE, projectId })).resolves.toMatchObject({
        name: "Renamed",
        config: TEXT_RULES.config,
      });
    });
  });

  describe("given an evaluator changed into code and its copies", () => {
    /** @scenario "A push to copies that stops one guardrail writes none of them" */
    it("writes no copy when the push or the sync would stop a guardrail", async () => {
      const { app } = appWithGuardrailsOn(["copy_2"]);
      await create(app, TEXT_RULES);
      await copyAs(app, "copy_1");
      await copyAs(app, "copy_2");
      await save(app, codeTaking("input", "output"));
      const refused = { code: "evaluator_guardrails_stopped" };

      await expect(
        app.pushToCopies({ projectId, evaluatorId: SOURCE, actorId: ada.id }),
      ).rejects.toMatchObject(refused);
      await expect(
        app.syncFromSource({ projectId: copyProjectId, evaluatorId: "copy_2", actorId: ada.id }),
      ).rejects.toMatchObject(refused);

      for (const id of ["copy_1", "copy_2"]) {
        expect(await stored(app, id, copyProjectId)).toMatchObject({ ...TEXT_RULES, version: 1 });
      }
    });

    /** @scenario "A copy becomes code when its source did" */
    it("pushes the type with the program", async () => {
      const { app } = appWithGuardrailsOn();
      await create(app, TEXT_RULES);
      await copyAs(app, "copy_1");
      const code = codeTaking("output");
      await save(app, code);
      await app.pushToCopies({ projectId, evaluatorId: SOURCE, actorId: ada.id });

      expect(await stored(app, "copy_1", copyProjectId)).toMatchObject({ ...code, version: 2 });
    });

    /** @scenario "A copy with no workflow does not become a workflow evaluator" */
    it("writes no copy when the source now runs a workflow the copy does not have", async () => {
      const { app } = setup();
      await create(app, TEXT_RULES);
      await copyAs(app, "copy_1");
      const data = { type: "workflow", workflowId: "workflow_1", config: {} } as const;
      await app.update({ id: SOURCE, projectId, data, caller: ada });
      const refused = { code: "validation_error" };

      await expect(
        app.pushToCopies({ projectId, evaluatorId: SOURCE, actorId: ada.id }),
      ).rejects.toMatchObject(refused);
      await expect(
        app.syncFromSource({ projectId: copyProjectId, evaluatorId: "copy_1", actorId: ada.id }),
      ).rejects.toMatchObject(refused);

      expect(await stored(app, "copy_1", copyProjectId)).toMatchObject({
        ...TEXT_RULES,
        version: 1,
      });
    });
  });

  describe("given a gateway that may save a guardrail at any moment", () => {
    /** @scenario "No guardrail is saved on an evaluator between the check of a write and the write" */
    it("holds the evaluator's guardrails across the check and the write, whatever writes", async () => {
      const asked = vi.fn<GatewayApi["findGuardrailsStoppedBy"]>();
      const { app, repository, createPinned } = setup({
        guardrails: { findGuardrailsStoppedBy: asked },
      });
      const held = new Set<string>();
      const seen: { step: "check" | "write"; id: string; isHeld: boolean }[] = [];
      const see = (step: "check" | "write", id: string) =>
        void seen.push({ step, id, isHeld: held.has(id) });
      asked.mockImplementation(async ({ evaluator }) => {
        see("check", evaluator.id);
        return [];
      });
      const original = {
        hold: repository.holdGuardrails.bind(repository),
        update: repository.update.bind(repository),
        updateNameAndConfig: repository.updateNameAndConfig.bind(repository),
        assignLabel: repository.assignLabel.bind(repository),
        removeLabel: repository.removeLabel.bind(repository),
      };
      repository.holdGuardrails = ({ evaluators, write }) =>
        original.hold({
          evaluators,
          write: async (writes) => {
            for (const { id } of evaluators) held.add(id);
            return write(writes).finally(() => held.clear());
          },
        });
      repository.update = (input) => (see("write", input.id), original.update(input));
      repository.updateNameAndConfig = (input) => (
        see("write", input.id),
        original.updateNameAndConfig(input)
      );
      repository.assignLabel = (input) => (
        see("write", input.evaluatorId),
        original.assignLabel(input)
      );
      repository.removeLabel = (input) => (
        see("write", input.evaluatorId),
        original.removeLabel(input)
      );
      const of = { projectId, evaluatorId: SOURCE };
      const inCopy = { projectId: copyProjectId, evaluatorId: "copy_1", actorId: ada.id };
      const heldOnce = (id: string) => [
        { step: "check", id, isHeld: true },
        { step: "write", id, isHeld: true },
      ];

      await create(app, TEXT_RULES);
      await copyAs(app, "copy_1");
      await save(app, codeTaking("output"));
      expect(seen.splice(0)).toEqual(heldOnce(SOURCE));
      await app.pushToCopies({ ...of, actorId: ada.id });
      expect(seen.splice(0)).toEqual(heldOnce("copy_1"));
      await app.restoreVersion({ ...of, version: 1, caller: ada });
      expect(seen.splice(0)).toEqual(heldOnce(SOURCE));
      await app.syncFromSource(inCopy);
      expect(seen.splice(0)).toEqual(heldOnce("copy_1"));
      await app.assignLabel({ ...of, label: "production", version: 2, caller: ada });
      expect(seen.splice(0)).toEqual(heldOnce(SOURCE));
      await app.removeLabel({ ...of, label: "production" });
      expect(seen.splice(0)).toEqual(heldOnce(SOURCE));
      const { id } = await createPinned();
      expect(seen.splice(0)).toEqual(heldOnce(id));
      await app.followLatestWorkflowVersion({ id, projectId, caller: ada });
      expect(seen.splice(0)).toEqual(heldOnce(id));
    });
  });

  describe("given a label on the first version", () => {
    const label = "production";
    const moveTo = (app: App, version: number) =>
      app.assignLabel({ projectId, evaluatorId: SOURCE, label, version, caller: ada });
    const remove = (app: App) => app.removeLabel({ projectId, evaluatorId: SOURCE, label });
    const labelled = async (app: App) =>
      (await app.listVersions({ projectId, evaluatorId: SOURCE })).labels.map(
        ({ version }) => version,
      );
    /** "production" on version 1, text rules, and `second` saved as version 2. */
    async function deployedFirst(second: Partial<Check> & { name?: string }) {
      const { app, asked } = appWithGuardrailsOn();
      await create(app, TEXT_RULES);
      await moveTo(app, 1);
      await save(app, second);
      asked.mockClear();
      return { app, asked };
    }
    const code = codeTaking("input", "output");
    const refused = {
      code: "evaluator_guardrails_stopped",
      meta: { evaluatorId: SOURCE, guardrails: ["Block refunds"], label },
    };

    /**
     * @scenario "Moving a label that stops a guardrail is refused"
     * @scenario "Removing a label that stops a guardrail is refused"
     */
    it.each([
      { name: "move it", write: (app: App) => moveTo(app, 2) },
      { name: "remove it", write: remove },
    ])("refuses to $name, naming the guardrail and the label", async ({ write }) => {
      const { app, asked } = await deployedFirst(code);
      asked.mockResolvedValue([{ id: "guardrail_1", name: "Block refunds" }]);

      await expect(write(app)).rejects.toMatchObject(refused);

      expect(asked).toHaveBeenCalledExactlyOnceWith({
        evaluator: expect.objectContaining({ id: SOURCE, projectId, ...code }),
        label,
      });
      expect(await labelled(app)).toEqual([1]);
    });

    /** @scenario "A card is not shown for a label that would stop a guardrail" */
    it("refuses what a card would ask about, and answers once the guardrail can run it", async () => {
      const { app, asked } = await deployedFirst(code);
      const move = { projectId, evaluatorId: SOURCE, label, version: 2 };
      asked.mockResolvedValueOnce([{ id: "guardrail_1", name: "Block refunds" }]);

      await expect(app.previewLabel(move)).rejects.toMatchObject(refused);
      await expect(app.previewLabel(move)).resolves.toBeDefined();

      expect(await labelled(app)).toEqual([1]);
    });

    /** @scenario "A label the guardrails keep running at is moved and removed" */
    it("moves and removes it when no guardrail stops", async () => {
      const { app, asked } = await deployedFirst(code);

      await moveTo(app, 2);
      expect(await labelled(app)).toEqual([2]);
      await save(app, TEXT_RULES);
      await remove(app);

      expect(await labelled(app)).toEqual([]);
      expect(asked.mock.calls.map(([input]) => input.label)).toEqual([label, undefined, label]);
    });

    /** @scenario "A label that changes nothing a guardrail runs asks nothing of the gateway" */
    it("asks nothing when the version differs only by name", async () => {
      const { app, asked } = await deployedFirst({ name: "Refund check" });

      await moveTo(app, 2);

      expect(asked).not.toHaveBeenCalled();
      expect(await labelled(app)).toEqual([2]);
    });
  });
});
