/**
 * @vitest-environment node
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { RAGAS_SQL_QUERY_EQUIVALENCE, ragasJudgesOf } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { llmJudgeRequestOf, llmJudgeSettingsOf } from "../evaluation-llm-judge.rules.ts";

const PROMPT = "Return false when {{output}} is rude";

function requestOf({
  settings,
  data,
}: {
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
}) {
  const read = llmJudgeSettingsOf({ resultType: "pass_fail", settings });
  return llmJudgeRequestOf({ resultType: "pass_fail", settings: read, data });
}

function askedTextOf(request: ReturnType<typeof requestOf>): string {
  if (request.kind !== "ask") throw new Error(`expected a call, got a skip: ${request.details}`);
  return request.messages
    .flatMap(({ content }) => (typeof content === "string" ? [content] : content))
    .map((part) => {
      if (typeof part === "string") return part;
      return part.type === "text" ? part.text : "";
    })
    .join("\n");
}

function sqlSettings(): Record<string, unknown> {
  const evaluatorType = RAGAS_SQL_QUERY_EQUIVALENCE;
  const [judge] = ragasJudgesOf({ evaluatorType, settings: {}, readsExpectedOutput: true });
  if (!judge) throw new Error("SQL equivalence has no judge");
  return judge.settings;
}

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

  /** @scenario Queries are not compared without a schema */
  it.each([
    QUERIES,
    { ...QUERIES, expected_contexts: [] },
    { ...QUERIES, expected_contexts: ["", " "] },
  ])("skips two queries with no schema: %j", (data) => {
    expect(requestOf({ settings: sqlSettings(), data })).toEqual({
      kind: "skip",
      details: "Nothing to compare with: expected_contexts is empty",
      reason: "evaluator_missing_field",
    });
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
