/**
 * @vitest-environment node
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import {
  RAGAS_FAITHFULNESS,
  RAGAS_RESPONSE_CONTEXT_PRECISION,
  RAGAS_SQL_QUERY_EQUIVALENCE,
  ragasJudgesOf,
} from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { llmJudgeRequestOf, llmJudgeSettingsOf } from "../evaluation-llm-judge.rules.ts";
import { settledJudgeRunOf } from "../evaluation-settled-judge.rules.ts";

const PROMPT = "Return false when {{output}} is rude";

function requestOf({
  settings,
  data,
  stableVariables,
}: {
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
  stableVariables?: string[];
}) {
  const read = llmJudgeSettingsOf({ resultType: "pass_fail", settings });
  const run = settledJudgeRunOf({ settings: read, data });
  return llmJudgeRequestOf({ resultType: "pass_fail", ...run, stableVariables });
}

function askedTextOf(request: ReturnType<typeof requestOf>): string {
  if (request.kind !== "ask") throw new Error(`expected a call, got a skip: ${request.details}`);
  return request.messages
    .map(({ content }) => {
      if (typeof content === "string") return content;
      return content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    })
    .join("\n");
}

function settingsOf(evaluatorType: string): Record<string, unknown> {
  const [judge] = ragasJudgesOf({ evaluatorType, settings: {} });
  if (!judge) throw new Error(`${evaluatorType} has no judge`);
  return judge.settings;
}

/** Under this limit, and over what the model takes beside its answer. */
const LIMIT = 1_048_000;
const LONG = "a".repeat(4 * 1_046_000);

const sqlSettings = () => settingsOf(RAGAS_SQL_QUERY_EQUIVALENCE);

const QUERIES = {
  output: "SELECT id FROM users WHERE active = true",
  expected_output: "SELECT id FROM users WHERE active = 1",
};

describe("the skips a judge's settings ask for", () => {
  /** @scenario Content over the limit is skipped, and no model is asked */
  it("skips content over the limit, with the limit and the count in the details", () => {
    const request = requestOf({
      settings: { prompt: PROMPT, max_tokens: 20, over_max_tokens: "skip" },
      data: { output: "a".repeat(400) },
    });

    expect(request).toEqual({
      kind: "skip",
      details: "Total tokens exceed the maximum of 20: 100",
      reason: "evaluator_input_too_large",
    });
  });

  /** @scenario Content under the limit is sent whole */
  it("counts the fields and not the prompt, and cuts nothing it did not skip", () => {
    const output = "a".repeat(8000);
    const request = requestOf({
      settings: {
        prompt: `${PROMPT}. ${"Be strict. ".repeat(100)}`,
        max_tokens: 2048,
        over_max_tokens: "skip",
      },
      data: { output },
    });

    expect(askedTextOf(request)).toContain(output);
    expect(request).not.toHaveProperty("note");
  });

  /** @scenario A large stable variable is sent whole when the whole request fits */
  it("does not cut a stable variable to a share of a limit the request is under", () => {
    const policy = "Refunds take 5 days. ".repeat(15_000);
    const run = { data: { output: "Hi", policy }, stableVariables: ["policy"] };
    const settings = { prompt: PROMPT, max_tokens: 100_000 };

    const whole = requestOf({ settings: { ...settings, over_max_tokens: "skip" }, ...run });
    const cut = requestOf({ settings, ...run });

    expect(askedTextOf(whole)).toContain(policy);
    expect(askedTextOf(cut)).not.toContain(policy);
  });

  /** @scenario What is sent without being named counts toward the limit */
  it.each([
    { data: { output: "Hi", input: "a".repeat(400) } },
    { data: { output: "Hi", policy: "a".repeat(400) }, stableVariables: ["policy"] },
  ])("counts content the prompt does not name: %j", (run) => {
    const settings = { prompt: PROMPT, max_tokens: 100, over_max_tokens: "skip" };

    expect(requestOf({ settings, ...run })).toMatchObject({
      kind: "skip",
      details: "Total tokens exceed the maximum of 100: 101",
    });
    expect(requestOf({ settings: { ...settings, named_fields_only: true }, ...run }).kind).toBe(
      "ask",
    );
  });

  /** @scenario Content the model cannot be sent whole is skipped, not cut */
  it.each([
    {
      cut: "content",
      settings: { ...settingsOf(RAGAS_FAITHFULNESS), max_tokens: LIMIT },
      data: { input: "Question?", output: LONG, contexts: ["The source."] },
    },
    {
      cut: "a variable",
      settings: { prompt: `${PROMPT}: {{notes}}`, max_tokens: LIMIT, over_max_tokens: "skip" },
      data: { output: "Hi", notes: LONG },
    },
    {
      cut: "a stable variable",
      settings: { prompt: PROMPT, max_tokens: LIMIT, over_max_tokens: "skip" },
      data: { output: "Hi", policy: LONG },
      stableVariables: ["policy"],
    },
  ])("skips a run whose $cut would be cut to the model's own limit", ({ settings, ...run }) => {
    const model = "openai/gpt-6-luna";

    expect(requestOf({ settings: { ...settings, model }, ...run })).toMatchObject({
      kind: "skip",
      reason: "evaluator_input_too_large",
    });
  });

  /** @scenario The size of the content is an estimate from its bytes */
  it.each([
    { script: "English", text: "The shop opens at nine. ", bytes: 24 },
    { script: "Japanese", text: "店は九時に開きます", bytes: 27 },
  ])("counts a token for every four bytes of $script", ({ text, bytes }) => {
    const settings = { prompt: PROMPT, max_tokens: 300, over_max_tokens: "skip" };
    const kindOf = (length: number) => {
      const whole = text.repeat(Math.floor(length / bytes));
      const output = whole + "a".repeat(length - Math.floor(length / bytes) * bytes);
      return requestOf({ settings, data: { output } }).kind;
    };

    expect(kindOf(1200)).toBe("ask");
    expect(kindOf(1201)).toBe("skip");
  });

  /** @scenario Queries are not compared without a schema */
  it.each([
    QUERIES,
    { ...QUERIES, expected_contexts: [] },
    { ...QUERIES, expected_contexts: ["", " "] },
  ])("skips two queries with no schema: %j", (data) => {
    expect(requestOf({ settings: sqlSettings(), data })).toEqual({
      kind: "skip",
      details: "Nothing to judge: the run has no expected_contexts",
      reason: "evaluator_missing_field",
    });
  });

  /** @scenario Contexts are not judged without any answer */
  it.each([{}, { output: " " }, { output: "", expected_output: "" }])(
    "skips contexts with no answer: %j",
    (answers) => {
      const settings = settingsOf(RAGAS_RESPONSE_CONTEXT_PRECISION);
      const data = { input: "Capital?", contexts: ["Paris is the capital"], ...answers };

      expect(requestOf({ settings, data })).toEqual({
        kind: "skip",
        details: "Nothing to judge: the run has no expected_output or output",
        reason: "evaluator_missing_field",
      });
    },
  );

  /** @scenario One answer is enough, and only that one is sent */
  it.each([
    { answers: { output: "It is Paris" }, sent: "It is Paris", left: "expected" },
    { answers: { expected_output: "Paris" }, sent: "# Answer\nParis", left: "{{output}}" },
    {
      answers: { output: "Lyon, I think", expected_output: "Paris" },
      sent: "# Answer\nParis",
      left: "Lyon",
    },
  ])("asks with $answers", ({ answers, sent, left }) => {
    const settings = settingsOf(RAGAS_RESPONSE_CONTEXT_PRECISION);
    const data = { input: "Capital?", contexts: ["Paris is the capital"], ...answers };
    const asked = askedTextOf(requestOf({ settings, data }));

    expect(asked).toContain(sent);
    expect(asked).not.toContain(left);
  });

  /** @scenario A field only the unused side names is not missing */
  it("does not skip for a field the run has and the prompt left out", () => {
    const settings = {
      prompt: "Judge {{output}}{% if expected_output %}{% else %} for {{input}}{% endif %}",
      skip_when_missing: ["input"],
    };
    const data = { input: "Capital?", output: "Paris", expected_output: "Paris" };

    expect(requestOf({ settings, data }).kind).toBe("ask");
  });

  /** @scenario The filled prompt holds the run's own queries */
  it("asks with the schema and both queries", () => {
    const data = { ...QUERIES, expected_contexts: ["Table users: id INT, active BOOLEAN"] };
    const asked = askedTextOf(requestOf({ settings: sqlSettings(), data }));

    expect(asked).toContain("Table users: id INT, active BOOLEAN");
    expect(asked).toContain(QUERIES.output);
    expect(asked).toContain(QUERIES.expected_output);
    expect(asked).not.toContain("{{");
  });

  /** @scenario A judge that names no skip has its content cut to fit */
  it("cuts long content for a judge that asks for no skip", () => {
    const output = "a".repeat(40_000);
    const request = requestOf({
      settings: { prompt: PROMPT, max_tokens: 2048 },
      data: { output },
    });

    expect(askedTextOf(request)).not.toContain(output);
    expect(request).toHaveProperty("note");
  });
});
