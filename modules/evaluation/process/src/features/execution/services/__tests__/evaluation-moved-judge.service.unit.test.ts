/** @see modules/evaluator/specs/retired-evaluators.feature */
import {
  LANGUAGE_DETECTION,
  promptVariablesOf,
  readRetiredEvaluator,
  retiredEvaluatorDefinitions,
  retiredEvaluatorTypes,
} from "@langwatch/evaluator-contract";
import { describe, expect, it, vi } from "vitest";

import type { RunEvaluationParams } from "../evaluation-execution.service.ts";
import { EvaluationMovedJudgeService } from "../evaluation-moved-judge.service.ts";

const PROMPT = "Compare {{output}} with {{expected_output}}.";
const ONLY_OUTPUT = { output: "It ships today.", expected_output: "" };

function movedFrom(
  types: string[],
  {
    isEditorOn = true,
    findModelToCall = async () => null,
  }: { isEditorOn?: boolean; findModelToCall?: () => Promise<string | null> } = {},
) {
  const findRetiredTypes = vi.fn(async () => types);
  const service = EvaluationMovedJudgeService.create({
    evaluators: { findRetiredTypes },
    editorFlag: { isOn: async () => isEditorOn },
    projectModels: { findModelToCall },
  });
  /** The settings a run reaches its judge with, and what it answers. */
  const settingsAskedOf = async (run: Partial<RunEvaluationParams> = {}) => {
    const asked: unknown[] = [];
    const result = await service.answer({
      run: {
        projectId: "project-1",
        evaluatorId: "evaluator-1",
        evaluatorType: "langevals/llm_boolean",
        settings: { prompt: PROMPT },
        data: { type: "default", data: { output: "Yes.", expected_output: "Yes." } },
        ...run,
      },
      runEvaluation: async ({ settings }) => {
        asked.push(settings);
        return { status: "processed", score: 1 };
      },
    });
    return { asked, result };
  };
  const skipsOf = (run: Partial<RunEvaluationParams> & { prompt?: string } = {}) => {
    const { prompt = PROMPT, ...rest } = run;
    return service.findSkips({
      projectId: "project-1",
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
      evaluatorType: "langevals/llm_boolean",
      settings: { prompt },
      data: { type: "default", data: ONLY_OUTPUT },
      ...rest,
    });
  };
  return { skipsOf, settingsAskedOf, findRetiredTypes };
}

describe("EvaluationMovedJudgeService", () => {
  /** @scenario "A moved check goes on asking the project's default model" */
  it("asks a called check the project's model as it is now, unless it was saved with one", async () => {
    let projectModel: string | null = "openai/gpt-6-luna";
    const moved = movedFrom([LANGUAGE_DETECTION], { findModelToCall: async () => projectModel });
    const saved = { settings: { prompt: PROMPT, model: "anthropic/claude-sonnet-5-5" } };

    const before = await moved.settingsAskedOf();
    projectModel = "anthropic/claude-haiku-5-5";
    const after = await moved.settingsAskedOf({ guardrailDirection: "request" });
    const pinned = await moved.settingsAskedOf(saved);
    projectModel = null;
    const none = await moved.settingsAskedOf();

    expect(before.asked).toEqual([{ prompt: PROMPT, model: "openai/gpt-6-luna" }]);
    expect(after.asked).toEqual([{ prompt: PROMPT, model: "anthropic/claude-haiku-5-5" }]);
    expect(pinned.asked).toEqual([saved.settings]);
    expect(none.asked).toEqual([]);
    expect(none.result).toMatchObject({ status: "error", error_type: "model_not_configured" });
  });

  /** @scenario "A judge a member saved without a model is called as before" */
  it("leaves a judge no upgrade wrote, and an online run, as they are", async () => {
    const findModelToCall = async () => "openai/gpt-6-luna";
    const monitor = { id: "monitor-1", isGuardrail: false, engine: null };
    const written = movedFrom([], { findModelToCall });
    const online = movedFrom([LANGUAGE_DETECTION], { findModelToCall });

    expect((await written.settingsAskedOf()).asked).toEqual([{ prompt: PROMPT }]);
    expect((await online.settingsAskedOf({ monitor })).asked).toEqual([{ prompt: PROMPT }]);
    expect(online.findRetiredTypes).not.toHaveBeenCalled();
  });

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it("refuses a run without a field the check required, at the version that runs", async () => {
    const { skipsOf, findRetiredTypes } = movedFrom(["langevals/llm_answer_match"]);

    await expect(skipsOf()).rejects.toMatchObject({
      code: "evaluator_missing_field",
      httpStatus: 400,
      message: "expected_output is required for LLM Answer Match evaluator",
    });
    const asked = { projectId: "project-1", evaluatorId: "evaluator-1", version: 2 };
    expect(findRetiredTypes).toHaveBeenCalledWith(asked);
  });

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it("tells an online run of a trace that the trace has no value", async () => {
    const { skipsOf } = movedFrom(["langevals/llm_answer_match"]);
    const trace = { trace_id: "trace-1" } as RunEvaluationParams["trace"] & object;

    await expect(skipsOf({ trace })).rejects.toMatchObject({
      message: "This trace has no expected output, so the evaluator skipped it",
      meta: { onTrace: true },
    });
  });

  /** @scenario "With the new editor off a guardrail on a moved check answers without the field" */
  it.each([
    ["the API", { isGuardrail: true }],
    ["the gateway", { guardrailDirection: "request" }],
  ] as const)(
    "judges a guardrail of %s with the editor off, refuses it on",
    async (_, guardrail) => {
      const types = ["langevals/llm_answer_match"];
      const refused = { code: "evaluator_missing_field" };

      expect(await movedFrom(types, { isEditorOn: false }).skipsOf(guardrail)).toEqual([]);
      await expect(movedFrom(types).skipsOf(guardrail)).rejects.toMatchObject(refused);
      await expect(movedFrom(types, { isEditorOn: false }).skipsOf()).rejects.toMatchObject(
        refused,
      );
    },
  );

  /** @scenario "A moved check online with the new editor off is judged as before" */
  it("judges an online run with the editor off, and reads no versions", async () => {
    const trace = { trace_id: "trace-1" } as RunEvaluationParams["trace"] & object;
    const moved = movedFrom(["langevals/llm_answer_match"], { isEditorOn: false });

    expect(await moved.skipsOf({ trace })).toEqual([]);
    expect(moved.findRetiredTypes).not.toHaveBeenCalled();
  });

  /** @scenario "Every question the upgrade writes reads the fields its check required" */
  it.each(retiredEvaluatorTypes())("the question written for %s reads them all", (retiredType) => {
    const read = readRetiredEvaluator({ evaluatorType: retiredType, settings: {} });
    if (read.kind !== "retired") throw new Error("expected a retired check");
    const { prompt } = read.judgeOn({ model: "openai/gpt-6-luna", kind: "llm_judge" }).settings;
    const [definition] = retiredEvaluatorDefinitions(retiredType);

    expect(promptVariablesOf(prompt)).toEqual(
      expect.arrayContaining([...(definition?.requiredFields ?? ["none"])]),
    );
  });

  /** @scenario "A judge a person wrote requires no more than before" */
  it.each([
    ["a judge a person wrote", [], PROMPT],
    ["a prompt that no longer reads it", ["langevals/llm_answer_match"], "Is {{output}} kind?"],
    [
      "a prompt that reads it inside a condition",
      ["langevals/llm_answer_match"],
      "Is {{output}} right?{% if expected_output %} Like {{expected_output}}{% endif %}",
    ],
  ])("lets the judge be asked for %s", async (_what, types, prompt) => {
    expect(await movedFrom(types).skipsOf({ prompt })).toEqual([]);
  });

  /** @scenario "A moved check still skips a run it has nothing to read for" */
  it("skips a language detection without an input while its edited question reads it", async () => {
    const { skipsOf } = movedFrom([LANGUAGE_DETECTION]);
    const data = { type: "default" as const, data: { output: "It ships today." } };
    const edited = "Read {{input}}. Is {{output}} in that language, or a close one?";

    expect(await skipsOf({ data, prompt: edited })).toEqual([
      { status: "skipped", details: "Skipped: there is no input to compare the output with." },
    ]);
    expect(await skipsOf({ data, prompt: "Is {{output}} in French?" })).toEqual([]);
  });

  /** @scenario "The check an evaluator was moved from is read from its versions" */
  it("reads no versions for a run that lacks nothing, or names no saved judge", async () => {
    const { skipsOf, findRetiredTypes } = movedFrom(["langevals/llm_answer_match"]);
    const data = { output: "Yes.", expected_output: "Yes." };

    expect(await skipsOf({ data: { type: "default", data } })).toEqual([]);
    expect(await skipsOf({ evaluatorId: undefined })).toEqual([]);
    expect(await skipsOf({ evaluatorType: "langevals/exact_match" })).toEqual([]);
    expect(findRetiredTypes).not.toHaveBeenCalled();
  });
});
