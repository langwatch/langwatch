/** @see modules/evaluation/specs/judge-prompt-conditions.feature */
import { describe, expect, it } from "vitest";

import { estimatedEngineOf } from "../../features/estimate/rules/online-evaluation-estimate-pricing.rules.ts";
import { usuallyFilledOf } from "../../features/estimate/rules/online-evaluation-estimate.rules.ts";
import { llmJudgeRequestOf, llmJudgeSettingsOf } from "../evaluation-llm-judge.rules.ts";
import { judgeVariablesCheckOf } from "../evaluation-missing-variables.rules.ts";
import { settledCallOf, settledJudgeRunOf } from "../evaluation-settled-judge.rules.ts";
import { findMissingGuardrailVariables } from "../guardrail-call.rules.ts";
import { hasPromptValue, settledJudgePromptOf } from "../judge-prompt-conditions.rules.ts";

const JUDGE = "langevals/llm_boolean";
const PROMPT =
  "Grade {{output}}{% if expected_output %} against {{expected_output}}{% else %} alone{% endif %}.";

function requestOf({
  settings,
  data,
}: {
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
}) {
  const run = settledJudgeRunOf({
    settings: llmJudgeSettingsOf({ resultType: "pass_fail", settings }),
    data,
  });
  return llmJudgeRequestOf({ resultType: "pass_fail", ...run });
}

describe("whether a run has a value of a name", () => {
  /** @scenario "The side a run takes follows whether its variable has a value" */
  it.each([
    [{ x: "text" }, true],
    [{ x: 0 }, true],
    [{ x: false }, true],
    [{ x: ["", "one"] }, true],
    [{ x: { id: 1 } }, true],
    [{}, false],
    [{ x: undefined }, false],
    [{ x: null }, false],
    [{ x: "  \n" }, false],
    [{ x: "null" }, false],
    [{ x: "null and void" }, true],
    [{ x: [] }, false],
    [{ x: ["", null] }, false],
    [{ x: {} }, false],
  ])("reads %j as %s", (data, expected) => {
    expect(hasPromptValue({ name: "x", data })).toBe(expected);
  });

  /** @scenario "The side a run takes follows whether its variable has a value" */
  it("reads contexts sent as JSON text as the list they are", () => {
    expect(hasPromptValue({ name: "contexts", data: { contexts: "[]" } })).toBe(false);
    expect(hasPromptValue({ name: "contexts", data: { contexts: '["one"]' } })).toBe(true);
    expect(hasPromptValue({ name: "toString", data: {} })).toBe(false);
  });

  /** @scenario "A conversation without a turn is no value" */
  it.each([
    ["[]", false],
    ["  ", false],
    ['[{"input":"","output":" "}]', false],
    ["[{}]", false],
    [[], false],
    [[{ input: "" }], false],
    ['[{"input":"hi"}]', true],
    [[{ output: "hello" }], true],
    ["user: hi", true],
    ["[10:02] user: hi", true],
  ])("reads the conversation %j as %s", (conversation, expected) => {
    expect(hasPromptValue({ name: "conversation", data: { conversation } })).toBe(expected);
  });

  /** @scenario "A file counts as a value only for the field it is sent with" */
  it("does not count a file of the trace for a field that is not its text", () => {
    const prompt = "{% if input %}has it{% else %}has none{% endif %}";
    const files = [{ kind: "image", source: { type: "cut" } }];
    const traceMedia = { input: { text: "Look at this", files } };
    const settled = (input: string, media: object) =>
      settledJudgePromptOf({ prompt, data: { input }, traceMedia: media } as never);

    expect(settled("", traceMedia)).toBe("has none");
    expect(settled("", { ...traceMedia, capturedAs: { input: "Look at this" } })).toBe("has it");
  });

  /** @scenario "A file counts as a value only for the field it is sent with" */
  it("counts an output that is only a file", () => {
    const prompt = "{% if output %}has it{% endif %}";
    const traceMedia = {
      output: { text: "", files: [{ kind: "image", source: { type: "cut" } }] },
    };
    expect(settledJudgePromptOf({ prompt, data: { output: "" }, traceMedia } as never)).toBe(
      "has it",
    );
    expect(settledJudgePromptOf({ prompt, data: { output: "" } })).toBe("");
  });
});

describe("an LLM judge's call", () => {
  /** @scenario "An LLM judge is sent and measured on the settled prompt" */
  it("holds one side in the instructions and in the task", () => {
    const settings = { prompt: PROMPT };
    const without = JSON.stringify(requestOf({ settings, data: { output: "42" } }));
    expect(without).toContain("Grade the output below alone.");
    expect(without).toContain("Grade 42 alone.");
    expect(without).not.toContain("{%");
    expect(without).not.toContain("expected_output");

    const data = { output: "42", expected_output: "41" };
    expect(JSON.stringify(requestOf({ settings, data }))).toContain("Grade 42 against 41.");
  });

  /** @scenario "An LLM judge is sent and measured on the settled prompt" */
  it("does not count the side left out towards the maximum tokens", () => {
    const long = "Read every context with care. ".repeat(1_000);
    const settings = {
      max_tokens: 1_000,
      prompt: `Is {{output}} polite?{% if contexts %}${long}{{contexts}}{% endif %}`,
    };
    const request = requestOf({ settings, data: { output: "Yes, of course.", contexts: [] } });
    expect(request).toMatchObject({ kind: "ask" });
    expect(request).not.toHaveProperty("note");
  });

  /** @scenario "An LLM judge is sent and measured on the settled prompt" */
  it("settles each message, and leaves out one with nothing left", () => {
    const messages = [
      { role: "system", content: "Judge it." },
      { role: "assistant", content: "{% if rubric %}{{rubric}}{% endif %}" },
      { role: "user", content: "{{output}}" },
    ];
    const request = requestOf({ settings: { messages }, data: { output: "42" } });
    expect(request).toMatchObject({ kind: "ask", messages: [{ role: "user" }] });
  });

  /** @scenario "Content that only the side left out names is not sent" */
  it("adds no section for content the saved prompt names", () => {
    const prompt =
      "{% if expected_output %}Grade {{expected_output}}{% else %}{{output}}{% endif %}";
    const data = { input: "why", output: "SECRET", expected_output: "41" };
    const sent = JSON.stringify(requestOf({ settings: { prompt }, data }));
    expect(sent).toContain("# Input\\nwhy");
    expect(sent).toContain("Grade 41");
    expect(sent).not.toContain("SECRET");
  });

  /** @scenario "A prompt stored before keeps its unclosed condition" */
  it("sends an unclosed condition as text", () => {
    const settings = { prompt: "Is it polite? {% if contexts %}" };
    const sent = JSON.stringify(requestOf({ settings, data: { output: "hi" } }));
    expect(sent).toContain("Is it polite? {% if contexts %}");
  });
});

describe("the content of a settled run", () => {
  const prompt = "{% if expected_output %}Grade {{expected_output}}{% else %}{{output}}{% endif %}";
  const data = { input: "why", output: "SECRET", expected_output: "41" };
  const kept = { input: "why", expected_output: "41" };

  /** @scenario "Content that only the side left out names is not sent" */
  it("leaves out the field only the other side names", () => {
    const settings = llmJudgeSettingsOf({ resultType: "pass_fail", settings: { prompt } });

    expect(settledJudgeRunOf({ settings, data })).toMatchObject({
      settings: { prompt: "Grade {{expected_output}}" },
    });
    expect(settledJudgeRunOf({ settings, data }).data).toEqual(kept);
    expect(settledCallOf({ settings: { prompt }, data })).toEqual({
      settings: { prompt: "Grade {{expected_output}}" },
      data: kept,
    });
  });

  /** @scenario "Content that only the side left out names is not sent" */
  it("keeps a call whose prompt holds no condition as it is", () => {
    const call = { settings: { prompt: "Is {{output}} polite?" }, data };

    expect(settledCallOf(call)).toEqual(call);
    expect(settledCallOf({ settings: {}, data })).toEqual({ settings: {}, data });
  });
});

describe("the variables a prompt with a condition needs", () => {
  const engine = { kind: "llm_judge", resultType: "pass_fail" } as const;
  const checkOf = (prompt: string, selectedVariables: string[]) =>
    judgeVariablesCheckOf({ engine, settings: { prompt }, selectedVariables });
  const missingOf = (prompt: string, sent: Record<string, unknown>) =>
    findMissingGuardrailVariables({
      checkType: JUDGE,
      sent,
      requiredFields: [],
      settings: { prompt },
    });
  const EITHER = "{% if expected_output %}{{expected_output}}{% else %}{{output}}{% endif %}";

  /** @scenario "A variable a condition can do without is not missing" */
  it("does not report the name a condition can do without", () => {
    expect(checkOf(PROMPT, ["output"])).toEqual({ kind: "readable" });
    expect(missingOf(PROMPT, { output: "42" })).toEqual([]);
    expect(missingOf(EITHER, { expected_output: "41" })).toEqual([]);
  });

  /** @scenario "A variable the side taken reads is still required" */
  it("reports what the side taken reads", () => {
    expect(checkOf(EITHER, ["input"])).toMatchObject({
      kind: "missing",
      error: { details: expect.stringContaining("{{output}}") },
    });
    expect(missingOf(EITHER, { input: "why" })).toEqual(["output"]);
    expect(missingOf(EITHER, { input: "why", expected_output: " " })).toEqual(["output"]);
  });

  /** @scenario "A variable a condition can do without is not missing" */
  it("reads a thread's empty conversation as one that has begun", () => {
    const prompt = "{% if conversation %}{{conversation}}{% else %}{{summary}}{% endif %}{{input}}";
    expect(missingOf(prompt, { input: "hi", conversation: "" })).toEqual([]);
    expect(missingOf(prompt, { input: "hi" })).toEqual(["summary"]);
    expect(missingOf(prompt, { input: "hi", conversation: "[]" })).toEqual(["summary"]);
  });
});

describe("what a draft with a condition is priced on", () => {
  const engine = { kind: "llm_judge", prompt: PROMPT } as const;
  const rows = (...values: unknown[]) => values.map((expected_output) => ({ expected_output }));
  const names = ["output", "expected_output"];

  /** @scenario "A draft is priced on the side most sampled traces take" */
  it("reads the side most sampled rows take", () => {
    expect(usuallyFilledOf({ rows: rows("a", "", null), names })).toEqual(["output"]);
    expect(usuallyFilledOf({ rows: rows("a", "b", null), names })).toEqual(names);
  });

  /** @scenario "A draft is priced on the side most sampled traces take" */
  it("counts an output that is only a file", () => {
    const refs = JSON.stringify([{ kind: "image", url: "/api/files/project_1/image" }]);
    const row = { input: "", output: "", online_estimate_output_media: refs };
    expect(usuallyFilledOf({ rows: [row], names: ["input", "output"] })).toEqual(["output"]);
  });

  /** @scenario "A draft is priced on the side most sampled traces take" */
  it("settles the prompt on them, and keeps it whole when nothing is selected", () => {
    expect(estimatedEngineOf({ engine, given: ["output"] }).prompt).toBe("Grade {{output}} alone.");
    expect(estimatedEngineOf({ engine, given: names }).prompt).toBe(
      "Grade {{output}} against {{expected_output}}.",
    );
    expect(estimatedEngineOf({ engine, given: undefined })).toBe(engine);
  });
});
