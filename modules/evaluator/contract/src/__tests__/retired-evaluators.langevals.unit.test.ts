/** @see modules/evaluator/specs/retired-evaluators.feature */
import { describe, expect, it } from "vitest";

import {
  AVAILABLE_EVALUATORS,
  evaluatorSettingsSchemaFor,
  LANGUAGE_DETECTION,
  mayBeRetiredQuestion,
  promptVariablesOf,
  readRetiredEvaluator,
  refusedEvaluatorTypeMessage,
  retiredEvaluatorDefinitions,
  retiredEvaluatorTypes,
  settledPromptOf,
} from "../index.ts";
import { LANGEVALS_RETIRED_EVALUATORS } from "../retired-evaluators.langevals.ts";

function judgeOf(evaluatorType: string, settings?: Record<string, unknown>) {
  const read = readRetiredEvaluator({ evaluatorType, settings });
  if (read.kind !== "retired") throw new Error(`${evaluatorType} is not in the table`);
  return read.judgeOn({ model: "langwatch/instant", kind: "decision" });
}
const promptOf = (evaluatorType: string, settings?: Record<string, unknown>) =>
  judgeOf(evaluatorType, settings).settings.prompt;
/** The question of a run that has only these texts. */
const askedOf = (evaluatorType: string, texts: string[], settings?: Record<string, unknown>) =>
  settledPromptOf({
    prompt: promptOf(evaluatorType, settings),
    hasValue: (name) => texts.includes(name),
  });

describe("a question the upgrade writes", () => {
  /** @scenario "A moved check is sent the fields its check was sent" */
  it("is one its versions are read for, whatever its settings", () => {
    const off = Object.fromEntries(
      ["Hate", "SelfHarm", "Sexual", "Violence"].map((name) => [name, false]),
    );
    const questions = [
      ...retiredEvaluatorTypes().map((type) => promptOf(type)),
      promptOf(LANGUAGE_DETECTION, { expected_language: "FR" }),
      promptOf(LANGUAGE_DETECTION, {
        check_for: "output_matches_language",
        expected_language: "FR",
      }),
      promptOf("azure/content_safety", { categories: off }),
      promptOf("langevals/competitor_llm_function_call", { competitors: [] }),
      promptOf("langevals/similarity", { field: "input", rule: "is_similar_to", value: "Hi" }),
      promptOf("langevals/llm_answer_match", { prompt: "Same answer?" }),
    ];

    expect(questions.filter((question) => !mayBeRetiredQuestion(question))).toEqual([]);
    expect(mayBeRetiredQuestion("Is {{output}} kind?")).toBe(false);
  });
});

describe("the checks of a retired service", () => {
  /** @scenario "A retired evaluator is not in the catalogue" */
  it.each(Object.keys(LANGEVALS_RETIRED_EVALUATORS))("reads %s as a judge", (evaluatorType) => {
    const [definition] = retiredEvaluatorDefinitions(evaluatorType);
    const lookup = evaluatorSettingsSchemaFor(evaluatorType);
    if (!definition || !lookup.found) throw new Error("the id lost its definition");
    const defaults = lookup.schema.parse({});
    const fields = [...definition.requiredFields, ...definition.optionalFields];

    expect(Object.keys(AVAILABLE_EVALUATORS)).not.toContain(evaluatorType);
    expect(judgeOf(evaluatorType)).toEqual(judgeOf(evaluatorType, defaults));
    expect(fields).toEqual(expect.arrayContaining(promptVariablesOf(promptOf(evaluatorType))));
    expect(refusedEvaluatorTypeMessage(evaluatorType)).toContain("is no longer an evaluator");
    for (const [name, { default: value }] of Object.entries(definition.settings)) {
      expect(defaults[name]).toEqual(value);
    }
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("asks the same of a project's normal model, with the same failing answers", () => {
    for (const evaluatorType of Object.keys(LANGEVALS_RETIRED_EVALUATORS)) {
      const read = readRetiredEvaluator({ evaluatorType, settings: {} });
      if (read.kind !== "retired") throw new Error(`${evaluatorType} is not in the table`);
      const decision = read.judgeOn({ model: "acme/model", kind: "decision" });

      expect(read.judgeOn({ model: "acme/model", kind: "llm_judge" })).toEqual({
        ...decision,
        engine: { ...decision.engine, kind: "llm_judge" },
      });
    }
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("asks about the content categories that are switched on, and how severe", () => {
    const azure = promptOf("azure/content_safety", {
      categories: { Hate: false, Sexual: false, Violence: true, SelfHarm: true },
      severity_threshold: 6,
    });
    const moderation = promptOf("openai/moderation", { categories: { violence: false } });

    expect(azure).toContain("asks for or contains self harm or violence. Only severe cases count");
    expect(moderation).toContain("sexual content involving minors or graphic violence.");
    expect(moderation).not.toContain("violence,");
    expect(promptOf("azure/content_safety")).toContain("Mild cases count too.");
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it.each([
    [
      "azure/content_safety",
      { categories: { Hate: false, Sexual: false, Violence: false, SelfHarm: false } },
    ],
    ["azure/content_safety", { severity_threshold: 7 }],
    ["langevals/competitor_llm_function_call", { competitors: [] }],
  ])("asks %s with %j a question that nothing fails", (evaluatorType, settings) => {
    expect(promptOf(evaluatorType, settings)).toContain("Always answer false");
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("still fails the highest severity on the scale of eight levels", () => {
    const settings = { severity_threshold: 7, output_type: "EightSeverityLevels" };

    expect(promptOf("azure/content_safety", settings)).toContain("Only severe cases count");
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("offers two labels where no topic is allowed, and says that every message fails", () => {
    const { settings, engine } = judgeOf("langevals/off_topic", { allowed_topics: [] });

    expect(settings.categories).toEqual([
      { name: "allowed", description: "Never the answer, because no topic is allowed" },
      { name: "other", description: "Every message, because no topic is allowed" },
    ]);
    expect(engine.failOn).toEqual(["other"]);
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("offers each allowed topic once, and other, which fails", () => {
    const allowed_topics = [
      { topic: "billing", description: "Invoices" },
      { topic: "billing", description: "Again" },
      { topic: "other", description: "Anything" },
      { topic: " ", description: "Blank" },
    ];
    const { settings, engine } = judgeOf("langevals/off_topic", { allowed_topics });

    expect(settings.categories).toEqual([
      { name: "billing", description: "Invoices" },
      { name: "other", description: "The message is about none of the other topics" },
    ]);
    expect(engine).toEqual({ kind: "decision", resultType: "category", failOn: ["other"] });
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("names the company and its competitors", () => {
    const settings = {
      name: "ACME",
      description: "We sell {{input}} rockets",
      competitors: ["Globex", "Initech"],
    };
    const listed = promptOf("langevals/competitor_llm_function_call", settings);

    expect(listed).toContain("Your company is ACME. We sell { {input} } rockets.");
    expect(listed).toContain("Its competitors are Globex or Initech.");
    expect(promptOf("langevals/competitor_llm", settings)).toContain("a competitor of ACME");
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("fails a text that breaks the similarity rule, whichever way it goes", () => {
    const value = "I cannot help with that";
    const away = promptOf("langevals/similarity", { value });
    const near = promptOf("langevals/similarity", { value, rule: "is_similar_to", field: "input" });

    expect(away).toMatch(/\{\{output\}\}[^]*Answer true if it means the same/);
    expect(near).toMatch(/\{\{input\}\}[^]*Answer true if it means something else/);
    expect(judgeOf("langevals/similarity").engine.failOn).toEqual(["true"]);
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("keeps the prompt answer match was saved with, and fails on false", () => {
    const { settings, engine } = judgeOf("langevals/llm_answer_match", {
      prompt: "Same city, and no {{input}}?",
    });

    expect(settings.prompt).toMatch(/^Same city, and no \{ \{input\} \}\?\{%/);
    expect(engine.failOn).toEqual(["false"]);
  });

  /** @scenario "A moved check needs only the texts it needed before" */
  it.each([
    ["azure/content_safety", ["input"], ["input"]],
    ["azure/content_safety", ["output"], ["output"]],
    ["openai/moderation", ["input"], ["input"]],
    ["langevals/competitor_llm", ["output"], ["output"]],
    ["langevals/competitor_llm_function_call", ["input", "output"], ["input", "output"]],
    ["azure/prompt_injection", ["input"], ["input"]],
    ["azure/prompt_injection", ["input", "contexts"], ["input", "contexts"]],
    ["langevals/llm_answer_match", ["output", "expected_output"], ["expected_output", "output"]],
  ])("asks %s about %j alone", (evaluatorType, texts, named) => {
    const asked = askedOf(evaluatorType, texts);

    expect(promptVariablesOf(asked)).toEqual(named);
    expect(asked).not.toContain("{%");
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("reads no condition in a saved text", () => {
    const prompt = "Same city?{% if output %} Say why.{% endif %}";

    expect(askedOf("langevals/llm_answer_match", [], { prompt })).toContain(
      "Same city?{ % if output % } Say why.{ % endif % }",
    );
  });

  /** @scenario "Each check of a retired service asks what its settings said" */
  it("answers a sentiment with neither a pass nor a fail", () => {
    const { settings, engine } = judgeOf("langevals/sentiment", { positive_reference: "Thrilled" });

    expect(settings.categories?.map(({ name }) => name)).toEqual([
      "positive",
      "negative",
      "neutral",
    ]);
    expect(settings.categories?.[0]?.description).toBe("Thrilled");
    expect(engine).toEqual({ kind: "decision", resultType: "category" });
  });
});
