/**
 * Sample rows made for an unsaved online evaluation, and how making them fails.
 * @see modules/evaluation/specs/online-evaluation-sample-rows.feature
 */
import { ModelNotConfiguredError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { EvaluationSampleRowsService } from "../evaluation-sample-rows.service.ts";

const INPUT = {
  projectId: "project-1",
  level: "trace" as const,
  variables: ["input", "output"],
  judgedOn: "Answer true if the agent promised a refund.",
  query: "SELECT TraceId, ComputedInput AS input, ComputedOutput AS output FROM traces",
};

const answered = (count: number) => ({
  rows: Array.from({ length: count }, (_, at) => ({
    variable_1: `question ${at}`,
    variable_2: `answer ${at}`,
  })),
});

function serviceWith({ isOn = true, answer }: { isOn?: boolean; answer: () => Promise<unknown> }) {
  const generateStructured = vi.fn<ModelProviderApi["generateStructured"]>(answer);
  const service = EvaluationSampleRowsService.create({
    flag: { isOn: async () => isOn },
    models: createApiFixture<ModelProviderApi>({ generateStructured }),
  });
  return { service, generateStructured };
}

describe("EvaluationSampleRowsService.generate()", () => {
  /** @scenario "Sample rows hold only the variables the evaluation reads" */
  it("answers 5 rows with the variables asked for and nothing else", async () => {
    const { service, generateStructured } = serviceWith({ answer: async () => answered(7) });

    const { rows } = await service.generate(INPUT);

    expect(generateStructured).toHaveBeenCalledOnce();
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({
      id: "sample-1",
      variables: { input: "question 0", output: "answer 0" },
    });
  });

  /** @scenario "The model is told what the evaluation judges and where each variable comes from" */
  it("asks with what the evaluation judges on, its query and its level", async () => {
    const { service, generateStructured } = serviceWith({ answer: async () => answered(5) });

    await service.generate({ ...INPUT, level: "conversation" });

    const [asked] = generateStructured.mock.calls[0]!;
    expect(asked).toMatchObject({ projectId: "project-1", featureKey: "datasets.generator" });
    expect(asked.prompt).toContain(INPUT.judgedOn);
    expect(asked.prompt).toContain(INPUT.query);
    expect(asked.prompt).toContain("- variable_2: output");
    expect(asked.prompt).toContain("one conversation");
    expect(asked.system).toContain("half should do badly");
  });

  /** @scenario "The model is told the shape of its answer" */
  it("names the rows field and the key of each value", async () => {
    const { service, generateStructured } = serviceWith({ answer: async () => answered(5) });

    await service.generate(INPUT);

    expect(generateStructured.mock.calls[0]![0].system).toContain(
      "Answer with only a JSON object with one field, rows: a list of objects, " +
        "each with a text field for every variable listed, named by its key such as variable_1.",
    );
  });

  /** @scenario "A variable that holds a list comes back as the list" */
  it("reads a list written as JSON, and leaves other text as it is", async () => {
    const messages = [{ role: "user", content: "Where is my order?" }];
    const { service } = serviceWith({
      answer: async () => ({
        rows: [{ variable_1: JSON.stringify(messages), variable_2: "[not a list" }],
      }),
    });

    const { rows } = await service.generate(INPUT);

    expect(rows[0]?.variables).toEqual({ input: messages, output: "[not a list" });
  });

  /** @scenario "A project without a working fast model is told so" */
  it("passes on that the project has no model, and refuses an answer without rows", async () => {
    const missing = new ModelNotConfiguredError({
      featureKey: "datasets.generator",
      role: "FAST",
      featureDisplayName: "Dataset generator",
      projectId: "project-1",
    });
    const none = serviceWith({ answer: () => Promise.reject(missing) });
    await expect(none.service.generate(INPUT)).rejects.toMatchObject({
      code: "model_not_configured",
    });

    const empty = serviceWith({ answer: async () => ({ rows: [] }) });
    await expect(empty.service.generate(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable: false,
    });
  });

  /** @scenario "Sample data is refused while the editor is off for the project" */
  it("calls no model while the editor is off", async () => {
    const { service, generateStructured } = serviceWith({
      isOn: false,
      answer: async () => answered(5),
    });

    await expect(service.generate(INPUT)).rejects.toMatchObject({
      code: "online_evaluation_test_unavailable",
    });
    expect(generateStructured).not.toHaveBeenCalled();
  });
});
