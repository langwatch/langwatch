/**
 * How to judge as a pure value: reading a saved evaluator, checking a draft with the evaluator
 * contract's rules, and writing it back without losing what the form does not show.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_JUDGE,
  estimateEngineOf,
  isSameJudge,
  judgeIssuesOf,
  judgeOfEvaluator,
  judgeWriteOf,
  promptVariablesOf,
  withCategories,
  withCodeInputs,
  withFailOnToggled,
  withResultType,
  type JudgeDraft,
} from "../online-evaluation-judge.ts";

const LLM: JudgeDraft = { ...DEFAULT_JUDGE, engine: "llm_judge" };
const VARIABLES = ["input", "output"];

describe("given a draft judge", () => {
  it("asks for an engine before anything else", () => {
    expect(judgeIssuesOf({ judge: DEFAULT_JUDGE, variables: VARIABLES })).toEqual([
      { field: "engine", message: "Pick how to judge." },
    ]);
  });

  it("passes the default LLM judge over input and output", () => {
    expect(judgeIssuesOf({ judge: LLM, variables: VARIABLES })).toEqual([]);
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
      judge: reading.judge,
      variables: ["output", "input"],
      base: reading.base,
    });
    expect((write.config as { inputs: unknown }).inputs).toEqual([
      { identifier: "output", type: "int" },
      { identifier: "input", type: "str" },
    ]);
  });

  /** @scenario "A decision judge whose reasons carry descriptions shows How to judge as read only" */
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

  it("shows a workflow evaluator read only", () => {
    expect(
      judgeOfEvaluator({ id: "evaluator_1", type: "workflow", config: {}, workflowId: "wf_1" })
        .kind,
    ).toBe("read_only");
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
    const added = judgeWriteOf({ judge, variables: ["context", "input", "output"], base });

    expect(isSameJudge(saved, reordered)).toBe(true);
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

  const drafts: { name: string; draft: Partial<JudgeDraft>; isYesNoOnly: boolean }[] = [
    { name: "pass or fail alone", draft: {}, isYesNoOnly: true },
    { name: "extra yes or no questions", draft: { questions: [yesNo] }, isYesNoOnly: true },
    {
      name: "a blank score question, which is not saved",
      draft: { questions: [{ ...score, instructions: " " }] },
      isYesNoOnly: true,
    },
    { name: "blank reasons, which are not saved", draft: { reasons: [" "] }, isYesNoOnly: true },
    { name: "a score question", draft: { questions: [yesNo, score] }, isYesNoOnly: false },
    { name: "a reason", draft: { reasons: ["rude"] }, isYesNoOnly: false },
    { name: "a score check", draft: { resultType: "score" }, isYesNoOnly: false },
    { name: "a category check", draft: { resultType: "category" }, isYesNoOnly: false },
  ];
  /** @scenario "The estimate is told whether a Decision model asks only yes or no questions" */
  it.each(drafts)("reads $name", ({ draft, isYesNoOnly }) => {
    expect(estimateEngineOf({ ...DECISION, ...draft })).toMatchObject({
      kind: "decision",
      isYesNoOnly,
    });
  });

  /** @scenario "The estimate is told the kind of each question a save asks" */
  it.each([
    { name: "pass or fail alone", draft: {}, kinds: ["boolean"] },
    { name: "a score check", draft: { resultType: "score" as const }, kinds: ["score"] },
    {
      name: "a category check with a score question and a reason",
      draft: { resultType: "category" as const, questions: [score], reasons: ["rude"] },
      kinds: ["category", "score", "category"],
    },
    {
      name: "a blank question, which is not saved",
      draft: { questions: [{ ...score, instructions: " " }] },
      kinds: ["boolean"],
    },
  ])("reads the kinds of $name", ({ draft, kinds }) => {
    expect(estimateEngineOf({ ...DECISION, ...draft })).toMatchObject({ questionKinds: kinds });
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
    expect(estimateEngineOf({ ...DECISION, questions })).toMatchObject({ questions: count });
  });

  /** @scenario "The estimate counts every question a save asks, up to the most it keeps" */
  it("counts the verdict, the most extra questions and a reason, and tells each kind", () => {
    const questions = [1, 2, 3, 4].map((n) => ({ ...yesNo, id: `q${n}` }));
    const engine = estimateEngineOf({ ...DECISION, questions, reasons: ["rude"] });

    expect(engine).toMatchObject({ questions: 6 });
    expect(engine?.questionKinds).toEqual([
      "boolean",
      "boolean",
      "boolean",
      "boolean",
      "boolean",
      "category",
    ]);
  });

  /** @scenario "The estimate is told whether a Decision model asks only yes or no questions" */
  it("says nothing of the kind for an LLM judge", () => {
    expect(estimateEngineOf(LLM)).not.toHaveProperty("isYesNoOnly");
  });
});
