/** @see modules/evaluator/specs/retired-evaluators.feature */
import {
  LANGUAGE_DETECTION,
  promptVariablesOf,
  readRetiredEvaluator,
  retiredEvaluatorDefinitions,
  retiredEvaluatorTypes,
} from "@langwatch/evaluator-contract";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { guardrailDataOf } from "../../../../rules/guardrail-call.rules.ts";
import { EvaluationDataService } from "../../../../services/evaluation-data.service.ts";
import type {
  EvaluationExecutionDeps,
  RunEvaluationParams,
} from "../evaluation-execution.service.ts";
import { EvaluationMovedJudgeService } from "../evaluation-moved-judge.service.ts";
import type { ProjectModelChoice } from "../evaluation-retired-evaluator.service.ts";

const PROMPT = "Compare {{output}} with {{expected_output}}.";
const ONLY_OUTPUT = { output: "It ships today.", expected_output: "" };

function movedFrom(
  types: string[],
  {
    isEditorOn = true,
    isBlocking = isEditorOn,
    projectModelOf = async () => ({ kind: "none" }),
  }: {
    isEditorOn?: boolean;
    /** Whether guardrails over REST and the SDKs block what was not judged (ADR-282). */
    isBlocking?: boolean;
    projectModelOf?: () => Promise<ProjectModelChoice>;
  } = {},
) {
  const findRetiredTypes = vi.fn(async () => types);
  const service = EvaluationMovedJudgeService.create({
    evaluators: { findRetiredTypes },
    editorFlag: { isOn: async () => isEditorOn },
    guardrailBlockFlag: { isOn: async () => isBlocking },
    retired: { projectModelOf },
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

/** What an online evaluation with the editor on reads from a trace for the moved answer match. */
function tracedData({ output, metadata }: { output: string; metadata: Trace["metadata"] }) {
  const trace: Trace = {
    trace_id: "trace-1",
    project_id: "project-1",
    metadata,
    timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
    output: { value: output },
    spans: [],
  };
  const mapping = {
    output: { source: "output" },
    expected_output: { source: "metadata", key: "expected_output" },
  };
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({ editorFlag: { isOn: async () => true } }),
  ).buildDataForEvaluation({
    evaluatorType: "langevals/llm_boolean",
    trace,
    mappings: { mapping, expansions: [] } as never,
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: 8_000,
    prompt: PROMPT,
  });
}

describe("EvaluationMovedJudgeService", () => {
  /** @scenario "A moved check goes on asking the project's default model" */
  it("asks the project's model of that moment, unless the check was saved with one", async () => {
    let choice: ProjectModelChoice = { kind: "normal", model: "openai/gpt-6-luna" };
    const moved = movedFrom([LANGUAGE_DETECTION], { projectModelOf: async () => choice });
    const saved = { settings: { prompt: PROMPT, model: "anthropic/claude-sonnet-5-5" } };

    const before = await moved.settingsAskedOf();
    choice = { kind: "own", model: "anthropic/claude-haiku-5-5" };
    const after = await moved.settingsAskedOf({ guardrailDirection: "request" });
    const pinned = await moved.settingsAskedOf(saved);
    const filledIn = await moved.settingsAskedOf({ ...saved, isDefaultModel: true });
    choice = { kind: "none" };
    const none = await moved.settingsAskedOf();

    expect(before.asked).toEqual([{ prompt: PROMPT, model: "openai/gpt-6-luna" }]);
    expect(after.asked).toEqual([{ prompt: PROMPT, model: "anthropic/claude-haiku-5-5" }]);
    expect(pinned.asked).toEqual([saved.settings]);
    expect(filledIn.asked).toEqual(after.asked);
    expect(none.asked).toEqual([]);
    expect(none.result).toMatchObject({ status: "error", error_type: "model_not_configured" });
  });

  /** @scenario "A judge a member saved without a model is called as before" */
  it("leaves a judge no upgrade wrote, and an online run, as they are", async () => {
    const normal = async () => ({ kind: "normal", model: "openai/gpt-6-luna" }) as const;
    const other = async () => ({ kind: "own", model: "openai/gpt-5" }) as const;
    const none = async () => ({ kind: "none" }) as const;
    const filledIn = { settings: { prompt: PROMPT, model: "openai/gpt-6-luna" } };
    const monitor = { id: "monitor-1", isGuardrail: false, isThreadLevel: false };
    const written = movedFrom([], { projectModelOf: other });
    const online = movedFrom([LANGUAGE_DETECTION], { projectModelOf: normal });

    expect((await written.settingsAskedOf()).asked).toEqual([{ prompt: PROMPT }]);
    expect((await written.settingsAskedOf({ monitor })).asked).toEqual([{ prompt: PROMPT }]);
    expect((await written.settingsAskedOf({ ...filledIn, isDefaultModel: true })).asked).toEqual([
      filledIn.settings,
    ]);
    expect((await online.settingsAskedOf({ monitor })).asked).toEqual([{ prompt: PROMPT }]);
    expect(online.findRetiredTypes).not.toHaveBeenCalled();
    const without = movedFrom([LANGUAGE_DETECTION], { projectModelOf: none });
    expect((await without.settingsAskedOf({ monitor })).asked).toEqual([]);
    const own = movedFrom([LANGUAGE_DETECTION], { projectModelOf: other });
    expect((await own.settingsAskedOf({ monitor })).asked).toEqual([
      { prompt: PROMPT, model: "openai/gpt-5" },
    ]);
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
  it("judges a guardrail of both doors with the editor off", async () => {
    const off = movedFrom(["langevals/llm_answer_match"], { isEditorOn: false });

    expect(await off.skipsOf({ isGuardrail: true })).toEqual([]);
    expect(await off.skipsOf({ guardrailDirection: "request" })).toEqual([]);
    await expect(off.skipsOf()).rejects.toMatchObject({ code: "evaluator_missing_field" });
  });

  /** @scenario "With the new editor off a guardrail on a moved check answers without the field" */
  it("refuses a guardrail of the API with the editor on, and skips one of the gateway", async () => {
    const { skipsOf } = movedFrom(["langevals/llm_answer_match"]);

    await expect(skipsOf({ isGuardrail: true })).rejects.toMatchObject({
      code: "evaluator_missing_field",
    });
    expect(await skipsOf({ guardrailDirection: "request" })).toEqual([
      {
        status: "skipped",
        details:
          "Skipped: LLM Answer Match needs the expected output, which this call does not have.",
      },
    ]);
  });

  /** @scenario "A moved check online with the new editor off is judged as before" */
  it("judges an online run with the editor off, and reads no versions", async () => {
    const trace = { trace_id: "trace-1" } as RunEvaluationParams["trace"] & object;
    const moved = movedFrom(["langevals/llm_answer_match"], { isEditorOn: false });

    expect(await moved.skipsOf({ trace })).toEqual([]);
    expect(moved.findRetiredTypes).not.toHaveBeenCalled();
  });

  /** @scenario "The new editor does not change what a guardrail answers" */
  it("reads the blocking flag for a guardrail of the API, and the editor's for the gateway", async () => {
    const types = ["langevals/llm_answer_match"];
    const editorOnly = movedFrom(types, { isEditorOn: true, isBlocking: false });
    const blockingOnly = movedFrom(types, { isEditorOn: false, isBlocking: true });

    expect(await editorOnly.skipsOf({ isGuardrail: true })).toEqual([]);
    await expect(blockingOnly.skipsOf({ isGuardrail: true })).rejects.toMatchObject({
      code: "evaluator_missing_field",
    });
    expect(await blockingOnly.skipsOf({ guardrailDirection: "request" })).toEqual([]);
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

  /** @scenario "A guardrail on a moved check reads the conversation it was sent" */
  it.each([
    ["the API", { isGuardrail: true }],
    ["the gateway", { guardrailDirection: "request" }],
  ] as const)("judges the conversation a guardrail of %s was sent", async (_, guardrail) => {
    const prompt = "Were the questions in {{conversation}} answered?";
    const { skipsOf } = movedFrom(["langevals/query_resolution"]);
    const conversation = [{ input: "Can I return it?", output: "Yes." }];
    const skipsWith = (sent: Record<string, unknown>, model: string) => {
      const settings = { prompt, model };
      const data = guardrailDataOf({ checkType: "langevals/llm_boolean", sent, settings });
      return skipsOf({ ...guardrail, prompt, data });
    };

    for (const model of ["openai/gpt-6-luna", INSTANT_EVAL_JUDGE_MODEL_ID]) {
      expect(await skipsWith({ input: "Hi", conversation }, model)).toEqual([]);
      for (const sent of [{ input: "Hi" }, { input: "Hi", conversation: [] }]) {
        expect(await skipsWith(sent, model)).toEqual([
          { status: "skipped", details: "Skipped: the conversation is empty." },
        ]);
      }
    }
  });

  /** @scenario "A moved check judges an output that is the word null" */
  it("judges the word null on a trace, and refuses the text of a null elsewhere", async () => {
    const { skipsOf } = movedFrom(["langevals/llm_answer_match"]);
    const trace = { trace_id: "trace-1" } as RunEvaluationParams["trace"] & object;
    const refused = { code: "evaluator_missing_field" };
    const said = await tracedData({ output: "null", metadata: { expected_output: "Yes." } });
    const written = await tracedData({ output: "Yes.", metadata: { expected_output: "null" } });
    const sent = { type: "default" as const, data: { output: "null", expected_output: "null" } };

    expect(await skipsOf({ trace, data: said })).toEqual([]);
    await expect(skipsOf({ trace, data: written })).rejects.toMatchObject(refused);
    await expect(skipsOf({ data: sent })).rejects.toMatchObject(refused);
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
