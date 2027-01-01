/**
 * How to judge as a pure value: reading a saved evaluator, checking a draft with the evaluator
 * contract's rules, and writing it back without losing what the form does not show.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { onlineEvaluationEstimateEngineSchema } from "@langwatch/evaluation-contract";
import {
  judgeExamplesBytesOf,
  judgeExamplesOf,
  promptVariablesOf,
  readRetiredEvaluator,
} from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { canHoldQueryResult } from "../online-evaluation-deterministic.ts";
import {
  judgeOverSelection,
  judgeSourceOf,
  sourceAfterEdit,
  sourceOverQuery,
  sourceWithRename,
} from "../online-evaluation-judge-source.ts";
import { judgeAfterUpdate, judgeUpdateSchema } from "../online-evaluation-judge-update.ts";
import {
  answersOf,
  CONVERSATION_DEFAULT_PROMPTS,
  DEFAULT_JUDGE,
  DEFAULT_PROMPTS,
  deriveEstimateEngine,
  isSameJudge,
  judgeIssuesOf,
  judgeOfEvaluator,
  judgeWriteOf,
  withCategories,
  withCodeInputs,
  withFailOnToggled,
  withResultType,
  type JudgeDraft,
  withLlmModel,
  withMessages,
  withVariableRead,
  withPrompt,
  withPromptMode,
} from "../online-evaluation-judge.ts";

const EVALS = "langwatch/evals-preview";

const LLM: JudgeDraft = {
  ...DEFAULT_JUDGE,
  engine: "llm_judge",
  llmModel: "openai/gpt-6-luna",
};
const VARIABLES = ["input", "output"];

describe("given a deterministic column's expression", () => {
  /** @scenario "A comparison over a text column counts as true or false" */
  it("reads a comparison as true or false and a bare text column as text", () => {
    expect(canHoldQueryResult("CapturedOutput = 'BAD'")).toBe(true);
    expect(canHoldQueryResult("(CapturedOutput = 'BAD')")).toBe(true);
    expect(canHoldQueryResult("has(tool_names(Spans), 'search')")).toBe(true);
    expect(canHoldQueryResult("length(tool_names(Spans)) > 2")).toBe(true);
    expect(canHoldQueryResult("tool_names(Spans) = []")).toBe(true);
    expect(canHoldQueryResult("CapturedOutput")).toBe(false);
    expect(canHoldQueryResult(" CapturedInput ")).toBe(false);
    expect(canHoldQueryResult("tool_names(Spans)")).toBe(false);
    expect(canHoldQueryResult("llm_readable_trace(Spans, 'full')")).toBe(false);
    expect(canHoldQueryResult("span_output(TraceId, 'tool)', '$')")).toBe(false);
    expect(canHoldQueryResult("span_output(TraceId, 'a\\'b)', '$') = 'x'")).toBe(true);
  });
});

describe("given a draft judge", () => {
  it("asks for an engine before anything else", () => {
    expect(judgeIssuesOf({ judge: DEFAULT_JUDGE, variables: VARIABLES })).toEqual([
      { field: "engine", message: "Pick how to judge." },
    ]);
  });

  it("passes the default LLM judge over input and output", () => {
    expect(judgeIssuesOf({ judge: LLM, variables: VARIABLES })).toEqual([]);
  });

  it("asks for a model when an LLM judge names none", () => {
    expect(judgeIssuesOf({ judge: { ...LLM, llmModel: "" }, variables: VARIABLES })).toEqual([
      { field: "model", message: "Pick a model for the LLM judge." },
    ]);
  });

  /** @scenario "The default score prompt says what each number means" */
  it("says what each number of the default score means at both levels", () => {
    for (const prompts of [DEFAULT_PROMPTS, CONVERSATION_DEFAULT_PROMPTS]) {
      const meanings = [...prompts.score.matchAll(/^([1-5]): \S+/gm)].map((match) => match[1]);
      expect(meanings).toEqual(["1", "2", "3", "4", "5"]);
    }
  });

  it("still reads the score prompt an earlier version wrote as one nobody edited", () => {
    const earlier =
      "Score from 1 to 5 how well the output answers the input.\n\nInput:\n{{input}}\n\nOutput:\n{{output}}";
    const judge = withResultType({ ...LLM, resultType: "score", prompt: earlier }, "category");
    expect(judge.prompt).toBe(DEFAULT_PROMPTS.category);
  });

  it("names a prompt variable the query does not select", () => {
    const judge = { ...LLM, prompt: "Read {{ context }} and {{input}}." };
    expect(judgeIssuesOf({ judge, variables: VARIABLES })).toEqual([
      {
        field: "prompt",
        message: "The prompt reads {{context}}, which the query does not select.",
      },
    ]);
  });

  it("refuses a category judge whose every answer fails", () => {
    const judge = withCategories(withResultType(LLM, "category"), ["resolved", "escalated"]);
    const marked = withFailOnToggled(withFailOnToggled(judge, "resolved"), "escalated");
    const issues = judgeIssuesOf({ judge: marked, variables: VARIABLES });
    expect(issues.map((issue) => issue.field)).toEqual(["answers"]);
  });

  it("asks a score judge for a range that goes up", () => {
    const judge = { ...withResultType(LLM, "score"), scoreMin: 5, scoreMax: 5 };
    expect(judgeIssuesOf({ judge, variables: VARIABLES })).toEqual([
      { field: "score", message: "The highest score is above the lowest." },
    ]);
  });

  it("asks code for at least one variable to read", () => {
    const judge = { ...DEFAULT_JUDGE, engine: "code" as const };
    expect(judgeIssuesOf({ judge, variables: [] })[0]?.field).toBe("code");
    expect(judgeIssuesOf({ judge, variables: VARIABLES })).toEqual([]);
  });

  it("moves the default prompt and the failing answers with the result type", () => {
    const scored = withResultType(LLM, "score");
    expect(scored.failOn).toEqual([]);
    expect(scored.prompt).toContain("Score from 1 to 5");
    const custom = withResultType({ ...LLM, prompt: "My own words" }, "category");
    expect(custom.prompt).toBe("My own words");
  });

  /** @scenario "Changing the result type and back keeps the marks and the reasons" */
  it("gives back the marks and reasons of a result type picked again", () => {
    const category = {
      ...withCategories(withResultType(LLM, "category"), ["resolved", "escalated"]),
      failOn: ["escalated"],
      reasons: ["wrong_order_status"],
    };
    const scored = withResultType(category, "score");
    expect(scored).toMatchObject({ failOn: [], reasons: [] });
    expect(withResultType(scored, "category")).toMatchObject({
      failOn: ["escalated"],
      reasons: ["wrong_order_status"],
    });
    expect(withResultType(scored, "pass_fail")).toMatchObject({
      failOn: ["false"],
      reasons: ["wrong_order_status"],
    });

    const cleared = { ...withResultType(scored, "pass_fail"), failOn: ["true"], reasons: [] };
    const back = withResultType(withResultType(cleared, "score"), "pass_fail");
    expect(back).toMatchObject({ failOn: ["true"], reasons: [] });
  });

  /** @scenario "Changing the result type and back keeps the marks and the reasons" */
  it("saves a stored decision judge unchanged after a visit to Score", () => {
    const judge: JudgeDraft = {
      ...LLM,
      engine: "decision",
      decisionModel: "openai/decisions:gpt-6-luna",
      reasons: ["wrong_order_status", "rude"],
    };
    const before = judgeWriteOf({ judge, variables: VARIABLES });
    const back = withResultType(withResultType(judge, "score"), "pass_fail");
    const after = judgeWriteOf({ judge: back, variables: VARIABLES });
    expect(after.decisionAsks?.reasons?.options.map(({ name }) => name)).toEqual([
      "wrong_order_status",
      "rude",
    ]);
    expect(isSameJudge(before, after)).toBe(true);
  });

  /** @scenario "The default prompt puts each variable under its own label" */
  it("labels each variable in the default prompt and still knows an earlier default", () => {
    expect(DEFAULT_PROMPTS.pass_fail).toBe(
      "Pass if the output answers what the input asks. Fail if it does not.\n\nInput:\n{{input}}\n\nOutput:\n{{output}}",
    );
    const earlier = {
      ...LLM,
      prompt:
        "Read {{input}} and {{output}}.\nPass if the output answers what the input asks. Fail if it does not.",
    };
    expect(
      judgeOverSelection({
        source: judgeSourceOf({ judge: earlier, level: "trace", followsDefaults: true }),
        selection: { level: "conversation", variables: ["conversation"] },
      }).prompt,
    ).toBe(CONVERSATION_DEFAULT_PROMPTS.pass_fail);
  });

  it("reads each prompt variable once, in order", () => {
    expect(promptVariablesOf("{{output}} {{ input }} {{output}}")).toEqual(["output", "input"]);
  });

  /** @scenario "Dotted prompt placeholders count as variables" */
  it("reads a dotted placeholder as one variable", () => {
    expect(promptVariablesOf("Tier {{ metadata.customer_tier }} for {{output}}")).toEqual([
      "metadata.customer_tier",
      "output",
    ]);
  });

  /** @scenario "Code refuses a query variable named self" */
  it("asks code to rename a query variable named self", () => {
    const judge = { ...DEFAULT_JUDGE, engine: "code" as const };
    const issues = judgeIssuesOf({ judge, variables: ["self", "output"] });
    expect(issues[0]).toMatchObject({ field: "code" });
    expect(issues[0]?.message).toContain("self");
  });

  it("rewrites the code's entry line to take the variables and keeps its body", () => {
    const code = "class Code:\n    def __call__(self, question: str) -> dict:\n        return {}\n";
    expect(withCodeInputs(code, ["input", "output"])).toBe(
      "class Code:\n    def __call__(self, input: str = None, output: str = None) -> dict:\n        return {}\n",
    );
  });
});

describe("given a saved evaluator", () => {
  it("reads a pass or fail LLM judge with its stored failing answers", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?", max_tokens: 400 },
      },
      engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
    });
    expect(reading.kind).toBe("editable");
    if (reading.kind !== "editable") return;
    expect(reading.judge).toMatchObject({
      engine: "llm_judge",
      llmModel: "openai/gpt-5",
      prompt: "Is {{output}} polite?",
      failOn: ["false"],
    });
  });

  it.each([
    { evaluatorType: "langevals/off_topic", answers: ["orders", "other"], failOn: ["other"] },
    {
      evaluatorType: "langevals/sentiment",
      answers: ["positive", "negative", "neutral"],
      failOn: [],
    },
  ])("opens the category judge $evaluatorType means with its answers", (retired) => {
    const read = readRetiredEvaluator({
      evaluatorType: retired.evaluatorType,
      settings: { allowed_topics: [{ topic: "orders", description: "Where an order is" }] },
    });
    if (read.kind !== "retired") throw new Error("the id is not in the table");
    const { engine, ...config } = read.judgeOn({
      model: "langwatch/instant-evals",
      kind: "decision",
    });
    const reading = judgeOfEvaluator({ id: "evaluator_1", type: "evaluator", config, engine });
    if (reading.kind !== "editable") throw new Error("expected an editable judge");

    expect(reading.judge).toMatchObject({ engine: "decision", resultType: "category" });
    expect(answersOf(reading.judge)).toEqual(retired.answers);
    expect(reading.judge.failOn).toEqual(retired.failOn);
    expect(judgeIssuesOf({ judge: reading.judge, variables: ["input"] })).toEqual([]);
  });

  /** @scenario "A judge saved without a model stays on the project's default model" */
  it("writes no model for a judge saved without one until a model is picked", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Is {{output}} ok?" } },
    });
    if (reading.kind !== "editable") throw new Error("expected an editable judge");
    // The page fills in the project's default model, so the member sees what answers.
    const shown = { ...reading.judge, llmModel: "openai/gpt-6-luna" };
    const settingsOf = (judge: JudgeDraft) =>
      judgeWriteOf({ judge, variables: VARIABLES, base: reading.base }).settings;

    expect(reading.judge.llmModel).toBe("");
    expect(judgeIssuesOf({ judge: reading.judge, variables: VARIABLES })).toEqual([]);
    expect(settingsOf({ ...shown, prompt: "Is {{output}} kind?" })).toEqual({
      prompt: "Is {{output}} kind?",
    });
    expect(settingsOf(withLlmModel({ judge: shown, model: "openai/gpt-5" }))).toMatchObject({
      model: "openai/gpt-5",
    });
  });

  /** @scenario "A judge saved without a model stays on the project's default model" */
  it("keeps the project's default model through a sent change that names no model", () => {
    const onDefault: JudgeDraft = { ...DEFAULT_JUDGE, engine: "llm_judge", isOnProjectModel: true };
    const after = (settings: Record<string, unknown>) =>
      judgeAfterUpdate({
        judge: onDefault,
        update: judgeUpdateSchema.parse({ config: { settings } }),
        now: {},
      });

    expect(after({ prompt: "Is {{output}} kind?" })).toMatchObject({
      judge: { prompt: "Is {{output}} kind?", isOnProjectModel: true },
    });
    const picked = after({ model: "openai/gpt-5" });
    expect(picked).toMatchObject({ kind: "judge", judge: { llmModel: "openai/gpt-5" } });
    expect(picked.kind === "judge" && picked.judge.isOnProjectModel).toBeFalsy();
  });

  it("keeps the settings the form does not show when written back", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?", max_tokens: 400 },
        extra: "kept",
      },
    });
    if (reading.kind !== "editable") throw new Error("expected an editable judge");
    const write = judgeWriteOf({
      judge: { ...reading.judge, prompt: "Is {{output}} kind?" },
      variables: VARIABLES,
      base: reading.base,
    });
    expect(write.config).toEqual({
      evaluatorType: "langevals/llm_boolean",
      settings: { model: "openai/gpt-5", prompt: "Is {{output}} kind?", max_tokens: 400 },
      extra: "kept",
    });
  });

  /** @scenario "Saved code keeps the types of its inputs" */
  it("keeps a saved code input's type and writes a new input as a string", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "code",
      config: {
        code: "class Code:\n    def __call__(self, output: int = None):\n        return {}\n",
        inputs: [{ identifier: "output", type: "int" }],
      },
    });
    if (reading.kind !== "editable") throw new Error("expected an editable judge");
    const write = judgeWriteOf({
      judge: { ...reading.judge, code: `${reading.judge.code}# reads input\n` },
      variables: ["output", "input"],
      base: reading.base,
    });
    expect((write.config as { inputs: unknown }).inputs).toEqual([
      { identifier: "output", type: "int" },
      { identifier: "input", type: "str" },
    ]);
  });

  /** @scenario "A decision judge whose reasons carry descriptions is kept as it is" */
  it("shows a decision judge with described reasons read only", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "langwatch/instant-evals", prompt: "Is {{output}} polite?" },
      },
      engine: {
        kind: "decision",
        resultType: "pass_fail",
        reasons: {
          options: [{ name: "rude", description: "Insults or talks down to the user" }],
          askWhen: "fail",
        },
      },
    });
    expect(reading.kind).toBe("read_only");
  });

  /** @scenario "A saved judge keeps its reasons on fail through an edit" */
  it("writes back the reasons a saved decision judge holds when its prompt changes", () => {
    const reasons = { options: [{ name: "rude", description: "" }], askWhen: "fail" as const };
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "langwatch/instant-evals", prompt: "Is {{output}} rude?" },
      },
      engine: { kind: "decision", resultType: "pass_fail", reasons },
    });
    if (reading.kind !== "editable") throw new Error("the saved judge is not editable");

    const write = judgeWriteOf({
      judge: { ...reading.judge, prompt: "Is {{output}} impolite?" },
      variables: VARIABLES,
    });

    expect(write.decisionAsks).toEqual({ reasons });
  });

  it("shows a workflow evaluator read only", () => {
    expect(
      judgeOfEvaluator({ id: "evaluator_1", type: "workflow", config: {}, workflowId: "wf_1" })
        .kind,
    ).toBe("read_only");
  });

  /** @scenario "A saved judge switched to a score starts on 1 to 5" */
  it("gives a saved pass or fail judge the default range, and a score judge without one 0 to 1", () => {
    const rangeOf = (evaluatorType: string) => {
      const reading = judgeOfEvaluator({
        id: "evaluator_1",
        type: "evaluator",
        config: { evaluatorType, settings: { model: "openai/gpt-5-mini", prompt: "Judge it." } },
      });
      if (reading.kind !== "editable") throw new Error(`${evaluatorType} is not editable`);
      return [reading.judge.scoreMin, reading.judge.scoreMax];
    };
    expect(rangeOf("langevals/llm_boolean")).toEqual([1, 5]);
    expect(rangeOf("langevals/llm_category")).toEqual([1, 5]);
    expect(rangeOf("langevals/llm_score")).toEqual([0, 1]);
  });

  it("shows settings it cannot read as read only rather than rewriting them", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: { evaluatorType: "langevals/llm_score", settings: { min: "low" } },
    });
    expect(reading.kind).toBe("read_only");
  });

  it("reads code with its source", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "code",
      config: { code: "class Code: pass", inputs: [{ identifier: "input", type: "str" }] },
    });
    expect(reading.kind === "editable" && reading.judge.engine).toBe("code");
  });

  /** @scenario "A test leaves out an example the draft can no longer answer" */
  it("judges with the examples whose answer the draft can still give", () => {
    const exampleOf = (label: string) => ({
      annotationId: `annotation_${label}`,
      variables: { output: label },
      expected: { label },
      note: "",
    });
    const examples = [exampleOf("resolved"), exampleOf("escalated")];
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_category",
        settings: {
          model: "openai/gpt-5",
          prompt: "Which one is {{output}}?",
          categories: ["resolved", "escalated", "open"].map((name) => ({ name })),
        },
      },
      engine: { kind: "llm_judge", resultType: "category", examples },
    });
    if (reading.kind !== "editable") throw new Error("expected an editable judge");
    const { judge, base } = reading;
    const heldBy = (draft: JudgeDraft) =>
      judgeExamplesOf(judgeWriteOf({ judge: draft, variables: VARIABLES, base }).engine);
    expect(heldBy(judge)).toEqual(examples);
    expect(heldBy(withCategories(judge, ["resolved", "open"]))).toEqual([examples[0]]);
    expect(heldBy(withResultType(judge, "pass_fail"))).toEqual([]);
    expect(heldBy(withResultType(withResultType(judge, "pass_fail"), "category"))).toEqual(
      examples,
    );
  });

  it("reads back the same evaluator it would write, so an untouched judge is unchanged", () => {
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_category",
        settings: {
          model: "openai/gpt-5",
          prompt: "Which one is {{output}}?",
          categories: [
            { name: "resolved", description: "" },
            { name: "escalated", description: "" },
          ],
        },
      },
      engine: { kind: "llm_judge", resultType: "category", failOn: ["escalated"] },
    });
    if (reading.kind !== "editable") throw new Error("expected an editable judge");
    const write = (judge: JudgeDraft) =>
      judgeWriteOf({ judge, variables: VARIABLES, base: reading.base });
    expect(isSameJudge(write(reading.judge), write(reading.judge))).toBe(true);
    expect(
      isSameJudge(write(reading.judge), write(withFailOnToggled(reading.judge, "resolved"))),
    ).toBe(false);
  });
});

describe("given a draft to save", () => {
  it("writes code with the query's variables as its inputs", () => {
    const write = judgeWriteOf({
      judge: { ...DEFAULT_JUDGE, engine: "code" },
      variables: VARIABLES,
      evaluatorId: "evaluator_9",
    });
    expect(write.type).toBe("code");
    expect(write.config.inputs).toEqual([
      { identifier: "input", type: "str" },
      { identifier: "output", type: "str" },
    ]);
    expect(write.evaluatorType).toBe("code/evaluator_9");
  });

  /** @scenario "Reordering the query's variables writes no new code evaluator version" */
  it("keeps a saved code evaluator's input order when the query lists them in another", () => {
    const judge: JudgeDraft = { ...DEFAULT_JUDGE, engine: "code", code: "x = 1" };
    const base = {
      type: "code" as const,
      config: {
        code: "x = 1",
        inputs: [
          { identifier: "output", type: "str" },
          { identifier: "input", type: "str" },
        ],
      },
    };
    const saved = judgeWriteOf({ judge, variables: ["output", "input"], base });
    const reordered = judgeWriteOf({ judge, variables: ["input", "output"], base });
    const variables = ["context", "input", "output"];
    const unchanged = judgeWriteOf({ judge, variables, base });
    const added = judgeWriteOf({ judge: { ...judge, code: "x = 2" }, variables, base });

    expect(isSameJudge(saved, reordered)).toBe(true);
    expect(isSameJudge(saved, unchanged)).toBe(true);
    expect(added.config.inputs).toEqual([
      { identifier: "output", type: "str" },
      { identifier: "input", type: "str" },
      { identifier: "context", type: "str" },
    ]);
  });

  it("writes a decision model's questions and reasons as its decision asks", () => {
    const write = judgeWriteOf({
      judge: {
        ...DEFAULT_JUDGE,
        engine: "decision",
        decisionModel: "langwatch/instant-evals",
        questions: [
          { id: "question_1", kind: "boolean", instructions: "Did it ask for the order?" },
          { id: "question_2", kind: "boolean", instructions: "  " },
        ],
        reasons: ["wrong_order_status", ""],
      },
      variables: VARIABLES,
    });
    expect(write.decisionAsks).toEqual({
      questions: [{ id: "question_1", kind: "boolean", instructions: "Did it ask for the order?" }],
      reasons: {
        options: [{ name: "wrong_order_status", description: "" }],
        askWhen: "fail",
      },
    });
    expect(write.settings.model).toBe("langwatch/instant-evals");
  });

  it("prices the verdict, four extra questions and the reasons as six", () => {
    const questions = [1, 2, 3, 4].map((index) => ({
      id: `question_${index}`,
      kind: "boolean" as const,
      instructions: "Did it ask for the order?",
    }));
    const engine = deriveEstimateEngine({
      ...DEFAULT_JUDGE,
      engine: "decision",
      questions,
      reasons: ["wrong_order_status"],
    });
    expect(engine?.questions).toBe(6);
  });

  /** @scenario "A judge's examples count in its estimated cost" */
  it("sizes the examples it can answer, and none for a judge without any", () => {
    const passed = {
      annotationId: "annotation_1",
      variables: { output: "Sure, whatever." },
      expected: { passed: false },
      note: "Dismissive.",
    };
    const scored = { ...passed, annotationId: "annotation_2", expected: { score: 2 } };
    const bytes = judgeExamplesBytesOf([passed]);

    expect(deriveEstimateEngine({ ...LLM, examples: [passed, scored] })?.examplesBytes).toBe(bytes);
    const decision = { ...LLM, engine: "decision" as const, examples: [passed] };
    expect(deriveEstimateEngine(decision)?.examplesBytes).toBe(bytes);
    expect(deriveEstimateEngine(LLM)).not.toHaveProperty("examplesBytes");
  });

  it("writes no failing answers for a score judge", () => {
    const write = judgeWriteOf({ judge: withResultType(LLM, "score"), variables: VARIABLES });
    expect(write.failOn).toBeNull();
    expect(write.settings).toMatchObject({ min: 1, max: 5 });
  });
});

describe("given a Decision model draft the cost strip prices", () => {
  const DECISION: JudgeDraft = { ...DEFAULT_JUDGE, engine: "decision" };
  const yesNo = { id: "q1", kind: "boolean", instructions: "Is it polite?" } as const;
  const score = {
    id: "q2",
    kind: "score",
    instructions: "How polite is it?",
    range: { min: 1, max: 5 },
  } as const;

  /** @scenario "The estimate is told each question a save asks, in its own words" */
  it.each([
    { name: "pass or fail alone", draft: {}, asks: { questions: 1, resultType: "pass_fail" } },
    {
      name: "a score check",
      draft: { resultType: "score" as const, scoreMin: 1, scoreMax: 7 },
      asks: { questions: 1, resultType: "score", range: { min: 1, max: 7 } },
    },
    {
      name: "a category check with a score question and a reason",
      draft: {
        resultType: "category" as const,
        categories: [{ name: "refund", description: "money back" }],
        questions: [score],
        reasons: ["rude"],
      },
      asks: {
        questions: 3,
        resultType: "category",
        categories: [{ name: "refund", description: "money back" }],
        extraQuestions: [score],
        reasons: [{ name: "rude", description: "" }],
      },
    },
    {
      name: "a blank reason and a blank question, which are not saved",
      draft: { reasons: [" "], questions: [{ ...score, instructions: " " }] },
      asks: { questions: 1, resultType: "pass_fail" },
    },
  ])("names the questions of $name", ({ draft, asks }) => {
    const { prompt } = DECISION;
    const engine = deriveEstimateEngine({ ...DECISION, ...draft });

    expect(engine).toEqual({ kind: "decision", prompt, ...asks });
    expect(onlineEvaluationEstimateEngineSchema.validate(engine)).toBe(true);
  });

  /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
  it("opens a stored 0 to 100 question as it is and prices it on ten levels", () => {
    const wide = { ...score, range: { min: 0, max: 100 } };
    const reading = judgeOfEvaluator({
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "langwatch/instant-evals", prompt: "Is it polite?" },
      },
      engine: { kind: "decision", resultType: "pass_fail", questions: [wide] },
    });
    if (reading.kind !== "editable") throw new Error(reading.reason);
    const engine = deriveEstimateEngine(reading.judge);

    expect(reading.judge.questions).toEqual([wide]);
    expect(engine?.extraQuestions).toEqual([{ ...score, range: { min: 1, max: 10 } }]);
    expect(onlineEvaluationEstimateEngineSchema.validate(engine)).toBe(true);
  });

  /** @scenario "A draft at its saved limits is estimated" */
  it("takes a draft whose questions, categories and reasons fill their limits", () => {
    const at = (count: number, name: string) =>
      Array.from({ length: count }, (_, index) => ({
        name: `${name}_${index}`,
        description: "d".repeat(500),
      }));
    const engine = deriveEstimateEngine({
      ...DECISION,
      resultType: "category",
      prompt: "p".repeat(100_000),
      categories: at(255, "category"),
      questions: Array.from({ length: 4 }, (_, index) => ({
        id: `question_${index + 1}`,
        kind: "category" as const,
        instructions: "q".repeat(2_000),
        options: at(20, "answer"),
      })),
      reasons: Array.from({ length: 12 }, (_, index) => `${"r".repeat(60)}_${index}`),
    });

    expect(onlineEvaluationEstimateEngineSchema.validate(engine)).toBe(true);
    // Well past what a server takes in a URL, so the strip sends it in a request's body.
    expect(JSON.stringify(engine).length).toBeGreaterThan(200_000);
  });

  /** @scenario "The estimate counts the questions a save keeps" */
  it.each([
    { name: "a blank question", questions: [{ ...score, instructions: " " }], count: 1 },
    {
      name: "one written and one blank question",
      questions: [yesNo, { ...yesNo, id: "q3", instructions: "" }],
      count: 2,
    },
    { name: "two written questions", questions: [yesNo, { ...yesNo, id: "q3" }], count: 3 },
  ])("counts $count question(s) for $name", ({ questions, count }) => {
    expect(deriveEstimateEngine({ ...DECISION, questions })).toMatchObject({ questions: count });
  });

  /** @scenario "The estimate counts every question a save asks, up to the most it keeps" */
  it("counts the verdict, the most extra questions and a reason", () => {
    const questions = [1, 2, 3, 4].map((n) => ({ ...yesNo, id: `q${n}` }));
    const engine = deriveEstimateEngine({ ...DECISION, questions, reasons: ["rude"] });

    expect(engine).toMatchObject({ questions: 6, extraQuestions: questions });
    expect(engine?.reasons).toHaveLength(1);
  });

  /** @scenario "The estimate is told each question a save asks, in its own words" */
  it("names no questions for an LLM judge", () => {
    expect(Object.keys(deriveEstimateEngine(LLM) ?? {}).toSorted()).toEqual([
      "kind",
      "model",
      "prompt",
    ]);
  });
});

describe("given an LLM judge on LangWatch Evals", () => {
  const judge: JudgeDraft = { ...LLM, llmModel: EVALS };
  const saved = (extra: Record<string, unknown> = {}) => {
    const { type, config, engine } = judgeWriteOf({ judge, variables: VARIABLES });
    return judgeOfEvaluator({ id: "evaluator_1", type, config, engine: { ...engine, ...extra } });
  };

  /** @scenario "An LLM judge can run on LangWatch Evals" */
  it("is stored and priced as the decision model that answers it, and opens as an LLM judge", () => {
    const write = judgeWriteOf({ judge, variables: VARIABLES });
    expect(write.settings.model).toBe(EVALS);
    expect(write.engine.kind).toBe("decision");
    expect(write.decisionAsks).toBeNull();
    expect(deriveEstimateEngine(judge)).toMatchObject({ kind: "decision", model: EVALS });
    expect(judgeIssuesOf({ judge, variables: VARIABLES })).toEqual([]);
    expect(saved()).toMatchObject({
      kind: "editable",
      judge: { engine: "llm_judge", llmModel: EVALS, decisionModel: "" },
    });
  });

  /** @scenario "An LLM judge can run on LangWatch Judge" */
  it("is stored, priced and opened the same way on LangWatch Judge", () => {
    const onJudge: JudgeDraft = { ...LLM, llmModel: "langwatch/judge-preview" };
    const { type, config, engine, settings } = judgeWriteOf({
      judge: onJudge,
      variables: VARIABLES,
    });
    expect(settings.model).toBe("langwatch/judge-preview");
    expect(deriveEstimateEngine(onJudge)).toMatchObject({ model: "langwatch/judge-preview" });
    expect(judgeIssuesOf({ judge: onJudge, variables: VARIABLES })).toEqual([]);
    expect(judgeOfEvaluator({ id: "evaluator_1", type, config, engine })).toMatchObject({
      kind: "editable",
      judge: { engine: "llm_judge", llmModel: "langwatch/judge-preview", decisionModel: "" },
    });
  });

  it("opens as a Decision model where it asks questions of its own, so a save keeps them", () => {
    const questions = [{ id: "question_1", kind: "boolean", instructions: "Did it ask?" }];
    expect(saved({ questions })).toMatchObject({
      kind: "editable",
      judge: { engine: "decision", decisionModel: EVALS, questions },
    });
  });

  /** @scenario "LangWatch Evals reads one prompt, so it offers no messages" */
  it("saves the prompt alone, and gives the messages back to another model", () => {
    const messages = [
      { role: "system" as const, content: "Is {{output}} polite?" },
      { role: "user" as const, content: "Reply: {{output}}" },
    ];
    const written = withPromptMode({ judge: withMessages({ judge, messages }), mode: "messages" });
    const { settings } = judgeWriteOf({ judge: written, variables: VARIABLES });
    expect(settings).toMatchObject({ prompt: "Is {{output}} polite?\n\nReply: {{output}}" });
    expect(settings).not.toHaveProperty("messages");

    const other = judgeWriteOf({ judge: { ...written, llmModel: LLM.llmModel }, variables: [] });
    expect(other.settings.messages).toEqual(messages);

    const edited = withPrompt({ judge: written, prompt: "Is {{output}} kind?" });
    const back = judgeWriteOf({ judge: { ...edited, llmModel: LLM.llmModel }, variables: [] });
    expect(back.settings.messages).toEqual([{ role: "system", content: "Is {{output}} kind?" }]);
  });

  /** @scenario "LangWatch Evals reads one prompt, so it offers no messages" */
  it("moves only the default system message when the result type changes", () => {
    const messages = [
      { role: "system" as const, content: DEFAULT_PROMPTS.pass_fail },
      { role: "user" as const, content: "Reply: {{output}}" },
    ];
    const written = withPromptMode({ judge: withMessages({ judge, messages }), mode: "messages" });

    expect(withResultType(written, "score").messages).toEqual([
      { role: "system", content: DEFAULT_PROMPTS.score },
      messages[1],
    ]);
  });
});

describe("given a judge written as messages", () => {
  const USER_ONLY = [
    { role: "user" as const, content: "Is {{output}} polite?" },
    { role: "assistant" as const, content: "Yes." },
  ];

  /** @scenario "Messages with no system message are kept when the mode is switched and back" */
  it("keeps user messages as they are through a visit to Prompt", () => {
    const judge = withMessages({ judge: LLM, messages: USER_ONLY });
    const prompt = withPromptMode({ judge, mode: "prompt" });
    expect(prompt.prompt).toBe("Is {{output}} polite?\n\nYes.");
    expect(withPromptMode({ judge: prompt, mode: "messages" }).messages).toEqual(USER_ONLY);
  });

  /** @scenario "Messages with no system message are kept when the mode is switched and back" */
  it("turns user messages into one when the prompt they read as is edited", () => {
    const judge = withMessages({ judge: LLM, messages: USER_ONLY });
    const edited = withPrompt({ judge, prompt: "Is {{output}} kind?" });
    expect(withPromptMode({ judge: edited, mode: "messages" }).messages).toEqual([
      { role: "user", content: "Is {{output}} kind?" },
    ]);
  });

  /** @scenario "A variable added to a judge written as messages goes in the last user message" */
  it("adds a variable at the end of the last user message", () => {
    const messages = [
      { role: "system" as const, content: "You are strict." },
      { role: "user" as const, content: "Is {{output}} polite?" },
    ];
    const judge = withMessages({ judge: { ...LLM, promptMode: "messages" }, messages });
    expect(withVariableRead({ judge, name: "input" }).messages).toEqual([
      messages[0],
      { role: "user", content: "Is {{output}} polite?\n\nInput:\n{{input}}" },
    ]);
  });

  /** @scenario "The single prompt follows the system message as it is edited" */
  it("carries a question edited under Decision model back to the system message", () => {
    const judge = withMessages({
      judge: { ...LLM, promptMode: "messages", engine: "decision" },
      messages: [
        { role: "system", content: "Old question?" },
        { role: "user", content: "{{output}}" },
      ],
    });
    const back: JudgeDraft = { ...withPrompt({ judge, prompt: "New?" }), engine: "llm_judge" };
    expect(judgeWriteOf({ judge: back, variables: VARIABLES }).settings).toMatchObject({
      prompt: "New?\n\n{{output}}",
      messages: [
        { role: "system", content: "New?" },
        { role: "user", content: "{{output}}" },
      ],
    });
  });

  /** @scenario "The single prompt follows the system message as it is edited" */
  it("keeps the prompt on the edited system message", () => {
    const judge = withMessages({
      judge: { ...LLM, promptMode: "messages", prompt: "Old question?" },
      messages: [
        { role: "system", content: "New question?" },
        { role: "user", content: "{{output}}" },
      ],
    });
    expect(judge.prompt).toBe("New question?");
    expect(withMessages({ judge, messages: [] }).prompt).toBe("New question?");
  });

  /** @scenario "Changing the result type changes the default prompt in both ways of writing it" */
  it("keeps the system message on the default prompt of the new result type", () => {
    const messages = [
      { role: "system" as const, content: DEFAULT_PROMPTS.pass_fail },
      { role: "user" as const, content: "{{output}}" },
    ];
    const judge = withResultType({ ...LLM, promptMode: "messages", messages }, "score");

    expect(judge.prompt).toBe(DEFAULT_PROMPTS.score);
    expect(judge.messages).toEqual([
      { role: "system", content: DEFAULT_PROMPTS.score },
      { role: "user", content: "{{output}}" },
    ]);
  });

  describe("when a saved judge is opened again", () => {
    const reopened = (system: string) => {
      const messages = [
        { role: "system", content: system },
        { role: "user", content: "{{output}}" },
      ];
      const reading = judgeOfEvaluator({
        id: "evaluator_1",
        type: "evaluator",
        config: {
          evaluatorType: "langevals/llm_boolean",
          settings: {
            model: "openai/gpt-6-luna",
            prompt: messages.map((message) => message.content).join("\n\n"),
            messages,
          },
        },
      });
      if (reading.kind !== "editable") throw new Error("the judge opened read-only");
      return reading.judge;
    };

    /** @scenario "Changing the result type changes the default prompt in both ways of writing it" */
    it("moves a system message still on the default to the new result type's", () => {
      const judge = reopened(DEFAULT_PROMPTS.pass_fail);

      expect(judge.prompt).toBe(DEFAULT_PROMPTS.pass_fail);
      expect(withResultType(judge, "score").messages[0]?.content).toBe(DEFAULT_PROMPTS.score);
    });

    /** @scenario "A system message someone wrote stays when the result type changes" */
    it("keeps a system message someone edited exactly as written", () => {
      const written = `${DEFAULT_PROMPTS.pass_fail}\nBe strict about refunds. `;
      const judge = reopened(written);

      for (const resultType of ["score", "category", "pass_fail"] as const) {
        const switched = withResultType(judge, resultType);
        expect(switched.messages).toEqual(judge.messages);
        expect(switched.messages[0]?.content).toBe(written);
      }
    });
  });
});

describe("given the query changes under a judge question", () => {
  const asked = (prompt: string): JudgeDraft => ({ ...LLM, prompt });
  const SELECTED = { trace: ["input", "output"], conversation: ["conversation"] } as const;
  type Level = keyof typeof SELECTED;
  type Selection = Parameters<typeof judgeOverSelection>[0]["selection"];
  const over = (level: Level, variables: readonly string[] = SELECTED[level]): Selection => ({
    level,
    variables,
  });
  /** The judge as saved or typed over what a query gave it. */
  const writtenOver = ({ judge, selection }: { judge: JudgeDraft; selection: Selection }) =>
    sourceOverQuery({ source: judgeSourceOf({ judge, level: selection.level }), selection });
  /** The words a question is shown with over each query in turn. */
  const shownOver = ({
    prompt,
    written,
    queries,
  }: {
    prompt: string;
    written: Selection;
    queries: readonly Selection[];
  }) => {
    const source = writtenOver({ judge: asked(prompt), selection: written });
    return queries.map((selection) => judgeOverSelection({ source, selection }).prompt);
  };

  /** @scenario "Changing the level rewrites the judge question's variables" */
  it("reads the new level's variables and keeps the rest of the question", () => {
    expect(
      shownOver({
        prompt: "Read {{conversation}}.\nSay how it ended.",
        written: over("conversation"),
        queries: [over("trace"), over("conversation")],
      }),
    ).toEqual([
      "Read {{input}} and {{output}}.\nSay how it ended.",
      "Read {{conversation}}.\nSay how it ended.",
    ]);
    expect(
      shownOver({
        prompt: "Did {{ output }} answer {{input}}?",
        written: over("trace"),
        queries: [over("conversation")],
      }),
    ).toEqual(["Did {{conversation}} answer {{conversation}}?"]);

    const same = asked("Was {{conversation}} resolved?");
    const source = writtenOver({ judge: same, selection: over("conversation") });
    expect(judgeOverSelection({ source, selection: over("conversation") })).toBe(same);
  });

  /** @scenario "A question goes back to its own words when its level is picked again" */
  it.each([
    "Question: {{input}} / Answer: {{output}}",
    "Read {{ input }} and {{ output }}.",
    "Was {{conversation}} kind?",
    "Rate the tone.",
    DEFAULT_PROMPTS.score,
  ])("gives back %j after a visit to the other level", (prompt) => {
    const [there, back, again] = shownOver({
      prompt,
      written: over("trace"),
      queries: [over("conversation"), over("trace"), over("conversation")],
    });
    expect(back).toBe(prompt);
    expect(again).toBe(there);
  });

  /** @scenario "A question goes back to its own words when its level is picked again" */
  it("takes what was edited at the other level as the question from then on", () => {
    const source = writtenOver({
      judge: asked("Question: {{input}} / Answer: {{output}}"),
      selection: over("trace"),
    });
    const shown = judgeOverSelection({ source, selection: over("conversation") });
    const edited = sourceAfterEdit({
      source,
      next: { ...shown, prompt: "Was {{conversation}} polite?" },
      selection: over("conversation"),
    });
    const at = (level: Level) =>
      judgeOverSelection({ source: edited, selection: over(level) }).prompt;
    expect(at("trace")).toBe("Was {{input}} and {{output}} polite?");
    expect(at("conversation")).toBe("Was {{conversation}} polite?");
  });

  /** @scenario "A question goes back to its own words when its level is picked again" */
  it("keeps the question behind the words when only the model changes", () => {
    const own = "Question: {{input}} / Answer: {{output}}";
    const source = writtenOver({ judge: asked(own), selection: over("trace") });
    const shown = judgeOverSelection({ source, selection: over("conversation") });
    const changed = sourceAfterEdit({
      source,
      next: { ...shown, llmModel: "openai/gpt-5" },
      selection: over("conversation"),
    });
    const back = judgeOverSelection({ source: changed, selection: over("trace") });
    expect(back).toMatchObject({ prompt: own, llmModel: "openai/gpt-5" });
  });

  /** @scenario "Changing the level rewrites the judge question's variables" */
  it("turns a default question into the new level's default", () => {
    expect(
      shownOver({
        prompt: CONVERSATION_DEFAULT_PROMPTS.pass_fail,
        written: over("conversation"),
        queries: [over("trace")],
      }),
    ).toEqual([DEFAULT_PROMPTS.pass_fail]);
  });

  /** @scenario "A default question the new query cannot answer stays as written" */
  it("keeps a default whose other default reads what the query does not select", () => {
    expect(
      shownOver({
        prompt: DEFAULT_PROMPTS.pass_fail,
        written: over("trace"),
        queries: [over("conversation", ["input"]), over("conversation", ["first_message"])],
      }),
    ).toEqual([DEFAULT_PROMPTS.pass_fail, DEFAULT_PROMPTS.pass_fail]);
  });

  /** @scenario "A saved default stays as saved while its query reads the same view" */
  it.each(["Score from 1 to 5 how well {{output}} answers {{input}}.", DEFAULT_PROMPTS.pass_fail])(
    "never swaps the saved default %j over the same view",
    (prompt) => {
      const judge = { ...asked(prompt), resultType: "score" as const };
      const source = writtenOver({ judge, selection: over("trace") });
      const cut = judgeOverSelection({ source, selection: over("trace", ["input"]) });
      expect(cut.prompt).toBe(prompt);
    },
  );

  /** @scenario "Changing the level rewrites the judge's messages too" */
  it("rewords every message with the prompt, and gives the words back", () => {
    const messages = [
      { role: "system" as const, content: DEFAULT_PROMPTS.pass_fail },
      { role: "user" as const, content: "Did {{output}} answer {{input}}?" },
    ];
    const judge = withMessages({ judge: { ...LLM, promptMode: "messages" }, messages });
    const source = writtenOver({ judge, selection: over("trace") });
    const there = judgeOverSelection({ source, selection: over("conversation") });
    expect(there.messages).toEqual([
      { role: "system", content: CONVERSATION_DEFAULT_PROMPTS.pass_fail },
      { role: "user", content: "Did {{conversation}} answer {{conversation}}?" },
    ]);
    expect(there.prompt).toBe(CONVERSATION_DEFAULT_PROMPTS.pass_fail);
    expect(judgeOverSelection({ source, selection: over("trace") }).messages).toEqual(messages);

    // Without its first message, the one left still has its own words behind it.
    const cut = sourceAfterEdit({
      source,
      next: withMessages({ judge: there, messages: there.messages.slice(1) }),
      selection: over("conversation"),
    });
    expect(judgeOverSelection({ source: cut, selection: over("trace") }).messages).toEqual(
      messages.slice(1),
    );
  });

  /** @scenario "A question whose variables the new query selects stays as written" */
  it("keeps a question the new query still answers, until an edit takes its variable away", () => {
    const prompt = "Is {{output}} polite?";
    expect(
      shownOver({
        prompt,
        written: over("trace"),
        queries: [over("conversation", ["output"]), over("conversation"), over("trace")],
      }),
    ).toEqual([prompt, "Is {{conversation}} polite?", prompt]);
  });

  /** @scenario "Putting a variable back in the query brings the question's own words back" */
  it("gives the words back when the variable it lost is selected again", () => {
    const prompt = "Compare {{output}} with {{conversation}}.";
    const both = over("conversation", ["output", "conversation"]);
    expect(
      shownOver({ prompt, written: both, queries: [both, over("conversation"), both] }),
    ).toEqual([prompt, "Compare {{conversation}} with {{conversation}}.", prompt]);
  });

  /** @scenario "Putting a variable back in the query brings the question's own words back" */
  it("reads a renamed variable by its new name, and by the old one once it is back", () => {
    expect(promptsAfter({ prompt: POLITE, steps: [RENAMED, TALK, ANSWER, TRACE] })).toEqual([
      "Is {{answer}} polite?",
      "Is {{conversation}} polite?",
      "Is {{answer}} polite?",
      POLITE,
    ]);
  });

  type Step =
    | Readonly<{ query: Selection }>
    | Readonly<{ rename: Readonly<{ from: string; to: string }> }>
    /** Each text the prompt holds in turn, as key presses leave it. */
    | Readonly<{ type: readonly ((shown: string) => string)[] }>;
  const add = (shown: string) => `${shown}!`;
  const cut = (shown: string) => shown.slice(0, -1);
  const TYPED: Step = { type: [add] };
  const UNDONE: Step = { type: [cut] };
  const TYPED_AND_UNDONE: Step = { type: [add, add, cut, cut] };
  const TRACE: Step = { query: over("trace") };
  const TALK: Step = { query: over("conversation") };
  const RENAMED: Step = { rename: { from: "output", to: "answer" } };
  const ANSWER: Step = { query: over("trace", ["input", "answer"]) };
  const BOTH = over("conversation", ["output", "conversation"]);

  /** The prompt shown after each step, by the calls the form makes. */
  const promptsAfter = ({
    prompt,
    written = over("trace"),
    steps,
  }: {
    prompt: string;
    written?: Selection;
    steps: readonly Step[];
  }) => {
    let selection = written;
    let source = writtenOver({ judge: asked(prompt), selection });
    return steps.map((step) => {
      if ("query" in step) selection = step.query;
      if ("rename" in step) {
        const { from, to } = step.rename;
        const variables = selection.variables?.map((name) => (name === from ? to : name));
        selection = { ...selection, variables };
        source = sourceWithRename({ source, rename: step.rename });
      }
      source = sourceOverQuery({ source, selection });
      for (const edit of "type" in step ? step.type : []) {
        const shown = judgeOverSelection({ source, selection });
        const next = withPrompt({ judge: shown, prompt: edit(shown.prompt) });
        source = sourceAfterEdit({ source, next, selection });
      }
      return judgeOverSelection({ source, selection }).prompt;
    });
  };

  const OWN = "Question: {{input}} / Answer: {{output}}";
  const POLITE = "Is {{output}} polite?";
  const COMPARE = "Compare {{output}} with {{conversation}}.";
  const EARLIER = "Score from 1 to 5 how well {{output}} answers {{input}}.";

  type Sequence = Readonly<{
    name: string;
    prompt: string;
    written?: Selection;
    steps: readonly Step[];
    shown: string;
  }>;

  /** @scenario "An edit typed and taken back leaves the question's own words" */
  it.each<Sequence>([
    {
      name: "type, undo, change view",
      prompt: OWN,
      steps: [TALK, TYPED_AND_UNDONE, TRACE],
      shown: OWN,
    },
    {
      name: "remove, type, undo, add back",
      prompt: COMPARE,
      written: BOTH,
      steps: [TALK, TYPED_AND_UNDONE, { query: BOTH }],
      shown: COMPARE,
    },
    {
      name: "type, change view and back, undo, change view",
      prompt: OWN,
      steps: [TALK, TYPED, TRACE, TALK, UNDONE, TRACE],
      shown: "Question: {{input}} and {{output}} / Answer: {{input}} and {{output}}",
    },
    {
      name: "type, change view, undo, change view",
      prompt: OWN,
      steps: [TYPED, TALK, UNDONE, TRACE],
      shown: "Question: {{input}} and {{output}} / Answer: {{input}} and {{output}}",
    },
    {
      name: "type, remove, undo, add back",
      prompt: COMPARE,
      written: BOTH,
      steps: [TYPED, TALK, UNDONE, { query: BOTH }],
      shown: "Compare {{conversation}} with {{conversation}}.",
    },
    {
      name: "type and undo, type, change view, undo, change view",
      prompt: OWN,
      steps: [TYPED_AND_UNDONE, TYPED, TALK, UNDONE, TRACE],
      shown: "Question: {{input}} and {{output}} / Answer: {{input}} and {{output}}",
    },
    {
      name: "add a column, type, change view, undo, type again, change view",
      prompt: OWN,
      steps: [
        { query: over("trace", ["input", "output", "cost"]) },
        TYPED,
        TALK,
        { type: [cut, add] },
        TRACE,
      ],
      shown: `${OWN}!`,
    },
    {
      name: "change view, type, add the variable back, undo, change view",
      prompt: POLITE,
      steps: [TALK, TYPED, { query: BOTH }, UNDONE, TRACE],
      shown: POLITE,
    },
    {
      name: "type in a default, change view, undo, change view",
      prompt: DEFAULT_PROMPTS.pass_fail,
      steps: [TYPED, TALK, UNDONE, TRACE],
      shown: DEFAULT_PROMPTS.pass_fail,
    },
    {
      name: "break a variable, type elsewhere, mend it, change view",
      prompt: OWN,
      steps: [TALK, { type: [cut, (shown) => `So: ${shown}`, (shown) => `${shown}}`] }, TRACE],
      shown: "So: Question: {{input}} and {{output}} / Answer: {{input}} and {{output}}",
    },
    {
      name: "remove, add another column, rename it to the name the prompt reads",
      prompt: COMPARE,
      written: BOTH,
      steps: [
        TALK,
        { query: over("conversation", ["last_output", "conversation"]) },
        { rename: { from: "last_output", to: "output" } },
      ],
      shown: COMPARE,
    },
    {
      name: "type in one view, type and undo in the other",
      prompt: "Was {{input}} kind?",
      steps: [TALK, TYPED, TRACE, TYPED_AND_UNDONE, TALK],
      shown: "Was {{conversation}} kind?!",
    },
    {
      name: "type in both views, undo both",
      prompt: OWN,
      steps: [TALK, TYPED, TRACE, TYPED, UNDONE, TALK, UNDONE, TRACE],
      shown: "Question: {{input}} and {{output}} / Answer: {{input}} and {{output}}",
    },
    {
      name: "type, change view",
      prompt: POLITE,
      steps: [TALK, TYPED, TRACE],
      shown: "Is {{output}} polite?!",
    },
    {
      name: "write another prompt, then the shown words again",
      prompt: POLITE,
      steps: [
        TALK,
        { type: [() => "", () => "Rate the tone.", () => "Is {{conversation}} polite?"] },
        TRACE,
      ],
      shown: POLITE,
    },
    {
      name: "type and undo in a default",
      prompt: EARLIER,
      steps: [TALK, TYPED_AND_UNDONE, TRACE],
      shown: EARLIER,
    },
    {
      name: "name ahead of the query, add it, type, undo, remove it",
      prompt: POLITE,
      written: over("conversation"),
      steps: [{ query: BOTH }, TYPED_AND_UNDONE, TALK],
      shown: "Is {{conversation}} polite?",
    },
    {
      name: "rename, type, undo, rename back",
      prompt: POLITE,
      steps: [RENAMED, TYPED_AND_UNDONE, { rename: { from: "answer", to: "output" } }],
      shown: POLITE,
    },
    {
      name: "rename, change view, type, undo, change view",
      prompt: POLITE,
      steps: [RENAMED, TALK, TYPED_AND_UNDONE, ANSWER],
      shown: "Is {{answer}} polite?",
    },
    {
      name: "rename, change to a view that selects the old name, change back",
      prompt: POLITE,
      steps: [RENAMED, { query: BOTH }, ANSWER],
      shown: "Is {{answer}} polite?",
    },
    {
      name: "rename, remove, add the old name back, add another under the new one",
      prompt: POLITE,
      steps: [
        RENAMED,
        { query: over("trace", ["input"]) },
        TRACE,
        { query: over("trace", ["input", "output", "answer"]) },
      ],
      shown: POLITE,
    },
    {
      name: "rename, give another variable the old name, remove, add back",
      prompt: OWN,
      steps: [
        RENAMED,
        { rename: { from: "input", to: "output" } },
        { query: over("trace", ["output"]) },
        { query: over("trace", ["output", "answer"]) },
      ],
      shown: "Question: {{output}} / Answer: {{answer}}",
    },
  ])("shows the right words after: $name", ({ shown, ...sequence }) => {
    expect(promptsAfter(sequence).at(-1)).toBe(shown);
  });

  /** @scenario "Messages that read alike keep their own words" */
  it.each([
    { name: "the first is removed", kept: [1] },
    { name: "the second is removed", kept: [0] },
    { name: "they change places", kept: [1, 0] },
  ])("gives each of two messages shown alike its own words when $name", ({ kept }) => {
    const messages = [
      { role: "user" as const, content: "{{input}}" },
      { role: "assistant" as const, content: "{{output}}" },
    ];
    const pick = <Item>(items: readonly Item[]) => kept.flatMap((at) => items.slice(at, at + 1));
    const judge = withMessages({ judge: { ...LLM, promptMode: "messages" }, messages });
    const source = writtenOver({ judge, selection: over("trace") });
    const there = judgeOverSelection({ source, selection: over("conversation") });
    expect(there.messages.map(({ content }) => content)).toEqual([
      "{{conversation}}",
      "{{conversation}}",
    ]);
    const edited = sourceAfterEdit({
      source,
      next: withMessages({ judge: there, messages: pick(there.messages) }),
      selection: over("conversation"),
    });
    expect(judgeOverSelection({ source: edited, selection: over("trace") }).messages).toEqual(
      pick(messages),
    );
  });

  /** @scenario "Messages that read alike keep their own words" */
  it("gives the single prompt the words of the message left, not of the one removed", () => {
    const messages = [
      { role: "system" as const, content: "Is {{output}} polite?" },
      { role: "user" as const, content: "Is {{input}} polite?" },
    ];
    const judge = withMessages({ judge: { ...LLM, promptMode: "messages" }, messages });
    const source = writtenOver({ judge, selection: over("trace") });
    const selection = over("conversation");
    const there = judgeOverSelection({ source, selection });
    const next = withMessages({ judge: there, messages: there.messages.slice(1) });
    const edited = sourceAfterEdit({ source, next, selection });
    const back = judgeOverSelection({ source: edited, selection: over("trace") });
    expect(back.messages.map(({ content }) => content)).toEqual(["Is {{input}} polite?"]);
    expect(back.prompt).toBe("Is {{input}} polite?");
  });

  /** @scenario "An edit typed and taken back leaves the question's own words" */
  it("never gives back the default of another result type", () => {
    const source = writtenOver({
      judge: asked(DEFAULT_PROMPTS.pass_fail),
      selection: over("trace"),
    });
    const selection = over("conversation");
    const edited = (from: typeof source, next: JudgeDraft) =>
      sourceAfterEdit({ source: from, next, selection });
    const shownBy = (from: typeof source) => judgeOverSelection({ source: from, selection });
    const scored = edited(source, withResultType(shownBy(source), "score"));
    const typed = edited(scored, { ...shownBy(scored), prompt: `${shownBy(scored).prompt}!` });
    const undone = edited(typed, { ...shownBy(typed), prompt: shownBy(scored).prompt });
    expect(judgeOverSelection({ source: undone, selection: over("trace") }).prompt).toBe(
      DEFAULT_PROMPTS.score,
    );
  });

  /** @scenario "A question is never reworded to a variable the query does not select" */
  it("rewords only to what the query selects", () => {
    const prompt = "Is {{output}} polite?";
    const written = over("trace");
    expect(
      shownOver({ prompt, written, queries: [over("conversation", ["first_message"])] }),
    ).toEqual([prompt]);

    const outputOnly = [over("trace", ["output"])];
    const kind = "Was {{conversation}} kind?";
    expect(shownOver({ prompt: kind, written: over("conversation"), queries: outputOnly })).toEqual(
      ["Was {{output}} kind?"],
    );
    const [byDefault] = shownOver({
      prompt: CONVERSATION_DEFAULT_PROMPTS.pass_fail,
      written: over("conversation"),
      queries: outputOnly,
    });
    expect(byDefault).toContain("Conversation:\n{{output}}");
  });

  /** @scenario "A name written in the question ahead of the query stays" */
  it("keeps a name the query never selected while its level stays", () => {
    const prompt = "Is {{output}} polite?";
    expect(
      shownOver({
        prompt,
        written: over("conversation"),
        queries: [over("conversation", ["conversation", "first_message"])],
      }),
    ).toEqual([prompt]);
  });

  it("leaves a saved question alone until its query has parsed", () => {
    const judge = asked("Is {{output}} polite?");
    const source = judgeSourceOf({ judge, level: "conversation" });
    const unread = { level: "conversation", variables: undefined } as const;
    expect(sourceOverQuery({ source, selection: unread })).toBe(source);
    expect(judgeOverSelection({ source, selection: unread })).toBe(judge);
    const read = sourceOverQuery({ source, selection: over("conversation") });
    expect(judgeOverSelection({ source: read, selection: over("conversation") })).toBe(judge);
  });
});
