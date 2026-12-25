/**
 * The evaluator app's template operations: listing them, and creating an evaluator that records
 * the template it was made from.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import { describe, expect, it } from "vitest";

import { proposalSystemPrompt } from "../../features/evaluator-templates/rules/evaluator-proposal.rules.ts";
import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const JUDGE = {
  evaluatorType: "langevals/llm_category",
  settings: { model: "langwatch/instant", prompt: "Read {{conversation}}." },
};

describe("EvaluatorModule templates", () => {
  describe("when a member creates an evaluator naming a template id no template carries", () => {
    /** @scenario "An evaluator made from an unknown template is refused" */
    it("refuses it with evaluator_template_not_found and writes nothing", async () => {
      const repository = MemoryEvaluatorRepository.create();
      const { app } = createEvaluatorTestApp({ repository });

      await expect(
        app.create({
          id: "evaluator-1",
          projectId: "project-1",
          name: "Made up",
          type: "evaluator",
          config: JUDGE,
          template: { id: "no-such-template", version: 1 },
        }),
      ).rejects.toMatchObject({ code: "evaluator_template_not_found", httpStatus: 404 });
      expect(await repository.findAll({ projectId: "project-1" })).toEqual([]);
    });

    /** @scenario "An evaluator made from an unknown template is refused" */
    it("refuses it the same way when created with defaults", async () => {
      const repository = MemoryEvaluatorRepository.create();
      const { app } = createEvaluatorTestApp({ repository });

      await expect(
        app.createWithDefaults({
          id: "evaluator-1",
          projectId: "project-1",
          name: "Made up",
          type: "evaluator",
          config: JUDGE,
          template: { id: "no-such-template", version: 1 },
        }),
      ).rejects.toMatchObject({ code: "evaluator_template_not_found", httpStatus: 404 });
      expect(await repository.findAll({ projectId: "project-1" })).toEqual([]);
    });
  });

  describe("when a member creates an evaluator naming a version the template never shipped", () => {
    /** @scenario "An evaluator made from an unknown template is refused" */
    it("refuses it with evaluator_template_not_found and writes nothing", async () => {
      const repository = MemoryEvaluatorRepository.create();
      const { app } = createEvaluatorTestApp({ repository });

      await expect(
        app.create({
          id: "evaluator-1",
          projectId: "project-1",
          name: "Task resolved",
          type: "evaluator",
          config: JUDGE,
          template: { id: "task-resolved", version: 99 },
        }),
      ).rejects.toMatchObject({ code: "evaluator_template_not_found" });
      expect(await repository.findAll({ projectId: "project-1" })).toEqual([]);
    });
  });

  describe("when a member creates an evaluator from a shipped template", () => {
    it("records the template's id and version", async () => {
      const { app } = createEvaluatorTestApp({ repository: MemoryEvaluatorRepository.create() });

      const created = await app.create({
        id: "evaluator-1",
        projectId: "project-1",
        name: "Task resolved",
        type: "evaluator",
        config: JUDGE,
        template: { id: "task-resolved", version: 1 },
      });

      expect(created).toMatchObject({ templateId: "task-resolved", templateVersion: 1 });
    });
  });

  /** @scenario "Templates are listed only with the online evaluations editor on" */
  it("lists none with the editor flag off", async () => {
    const { app } = createEvaluatorTestApp({ repository: MemoryEvaluatorRepository.create() });

    expect(await app.listTemplates({ projectId: "project-1" })).toEqual([]);
  });

  /** @scenario "A template taken out of the gallery is still turned on by its id" */
  it("gets a template by id that no list or proposal shows", async () => {
    const { app } = createEvaluatorTestApp({
      repository: MemoryEvaluatorRepository.create(),
      editorFlag: true,
    });

    const listed = await app.listTemplates({ projectId: "project-1" });
    const template = await app.getTemplate({ templateId: "false-success-claim" });

    expect(template.name).toBe("False success claim");
    expect(listed.map(({ id }) => id)).not.toContain(template.id);
    expect(proposalSystemPrompt()).not.toContain(template.name);
  });

  it("lists every shipped template and gets one by id", async () => {
    const { app } = createEvaluatorTestApp({
      repository: MemoryEvaluatorRepository.create(),
      editorFlag: true,
    });

    const templates = await app.listTemplates({ projectId: "project-1" });
    expect(templates.map((template) => template.id)).toContain("prompt-injection");
    expect((await app.getTemplate({ templateId: "harmful-content" })).name).toBe("Harmful content");
    await expect(app.getTemplate({ templateId: "nope" })).rejects.toMatchObject({
      code: "evaluator_template_not_found",
    });
  });
});
