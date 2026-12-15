/**
 * The corpus itself, and what the rule says about each schema in it, against what was written
 * beside the schema by hand.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import {
  INSTANT_EVAL_JSON_SCHEMA_REFUSALS,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { checkAnswerText, isValidAgainst } from "./answer-check.ts";
import { CORPUS, HAND_MADE_FIXTURES, REAL_FIXTURES } from "./corpus.ts";
import { expectedVerdictOf } from "./decision-verdict.ts";
import { fitOfFixture } from "./fixture-fit.ts";
import { objectSchema, type SchemaFixture } from "./fixture-types.ts";
import { QUESTION_ID } from "./run-constants.ts";

describe("the corpus itself", () => {
  it("has unique ids and a pinned size and shape", () => {
    const ids = CORPUS.map((fixture) => fixture.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(HAND_MADE_FIXTURES.length).toBe(142);
    expect(HAND_MADE_FIXTURES.every((fixture) => fixture.source === "hand-made")).toBe(true);
    expect(REAL_FIXTURES.every((fixture) => fixture.source !== "hand-made")).toBe(true);
  });

  it("names every refusal at least twice among the hand-made schemas", () => {
    for (const reason of INSTANT_EVAL_JSON_SCHEMA_REFUSALS) {
      const count = HAND_MADE_FIXTURES.filter(
        (fixture) => fixture.expected.outcome === "refused" && fixture.expected.reason === reason,
      ).length;
      expect(count, reason).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps its hand-written answers valid, and gives a sendable schema an example", () => {
    const sendable = CORPUS.filter((fixture) => !fixture.notSendable);
    const unsendable = CORPUS.filter((fixture) => fixture.notSendable);
    expect(unsendable.filter((fixture) => fixture.examples.length > 0)).toEqual([]);
    expect(sendable.filter((fixture) => fixture.examples.length === 0)).toEqual([]);
    const invalid = sendable.filter((fixture) =>
      fixture.examples.some(
        (example) => !isValidAgainst({ schema: fixture.schema, json: example.json }),
      ),
    );
    expect(invalid.map((fixture) => fixture.id)).toEqual([]);
  });

  it("gives a refused fixture no decision and a fitting one a decision for every example", () => {
    const wrong = CORPUS.filter((fixture) =>
      fixture.examples.some(
        (example) => (example.decision !== undefined) !== (fixture.expected.outcome === "fits"),
      ),
    );
    expect(wrong.map((fixture) => fixture.id)).toEqual([]);
  });
});

describe("the real schemas", () => {
  const SOURCES = ["DeepEval", "Ragas", "promptfoo", "OpenAI Cookbook", "Scenario"];
  const LICENCES = ["Apache-2.0", "MIT"];

  /** @scenario "Every real schema names its source, commit and licence" */
  it("names a public url, a full commit, a path and a licence for each", () => {
    const bad = REAL_FIXTURES.filter((fixture) => {
      const { source } = fixture;
      if (source === "hand-made") return true;
      const isPinned =
        /^[0-9a-f]{40}$/.test(source.commit) &&
        source.url.startsWith("https://github.com/") &&
        source.url.includes(`/blob/${source.commit}/`);
      return !(isPinned && source.path !== "" && LICENCES.includes(source.licence));
    });
    expect(bad.map((fixture) => fixture.id)).toEqual([]);
  });

  it("pins the sources and the ids of every real fixture", () => {
    const bySource = (name: string) =>
      REAL_FIXTURES.filter(
        (fixture) => fixture.source !== "hand-made" && fixture.source.name === name,
      ).map((fixture) => fixture.id);
    expect(SOURCES.map(bySource)).toEqual([
      [
        "deepeval/benchmarks-multiple-choice",
        "deepeval/tree-jailbreaking-on-topic",
        "deepeval/citation-faithfulness-verdict",
        "deepeval/dag-binary-judgement",
        "deepeval/g-eval-reason-score",
        "deepeval/task-completion-verdict",
      ],
      [
        "ragas/aspect-critic-output",
        "ragas/simple-criteria-output",
        "ragas/context-precision-output",
        "ragas/answer-accuracy-output",
        "ragas/answer-relevance-output",
        "ragas/nli-statement-output",
      ],
      [
        "promptfoo/anthropic-customer-schema",
        "promptfoo/vertex-tweet-schema",
        "promptfoo/openai-responses-event-schema",
        "promptfoo/structured-output-support-analysis",
        "promptfoo/structured-output-comparison",
        "promptfoo/structured-output-math",
      ],
      [
        "openai-cookbook/math-reasoning-literal",
        "openai-cookbook/math-reasoning-pydantic",
        "openai-cookbook/article-summary-pydantic",
        "openai-cookbook/product-search-parameters",
      ],
      ["scenario/finish-test-three-criteria"],
    ]);
  });

  it("says how many real schemas fit: one, because most ask for text or never say what true means", () => {
    const fitting = REAL_FIXTURES.filter((fixture) => fixture.expected.outcome === "fits");
    expect(fitting.map((fixture) => fixture.id)).toEqual([
      "deepeval/citation-faithfulness-verdict",
    ]);
    expect(REAL_FIXTURES).toHaveLength(23);
  });
});

describe("the rule on the corpus", () => {
  /** @scenario "Every corpus schema gets the decision written beside it" */
  it.each(CORPUS.map((fixture) => [fixture.id, fixture] as const))("%s", (_id, fixture) => {
    expect(observe(fixture)).toEqual(wanted(fixture));
  });
});

describe("the question of every schema that fits", () => {
  const fitting = CORPUS.filter((fixture) => fixture.expected.outcome === "fits");

  /** @scenario "The question says what yes and no mean for the field" */
  it.each(fitting.map((fixture) => [fixture.id, fixture] as const))("%s", (_id, fixture) => {
    const result = fitOfFixture(fixture);
    if (result.outcome !== "fits") throw new Error(result.reason);
    const { question, verdictField } = result;
    const field = JSON.stringify(verdictField);
    expect(question.instructions).toContain(`Give the value of the field ${field}`);
    if (question.kind !== "boolean") return;
    const { description } = (
      fixture.schema as { properties: Record<string, { description: string }> }
    ).properties[verdictField] ?? { description: "missing" };
    expect(question.criteria).toEqual([
      `${field} is true. About this field: ${description}`,
      `${field} is false. About this field: ${description}`,
    ]);
  });
});

describe("the drafts the rule takes", () => {
  const schema = objectSchema({
    properties: { ok: { type: "boolean", description: "True when the reply is polite." } },
    required: ["ok"],
  });

  /** @scenario "A schema naming a draft the check cannot read is refused" */
  it.each(
    ["draft-07", "draft/2019-09", "draft/2020-12", "draft-06"].flatMap((draft) =>
      ["http", "https"].flatMap((scheme) =>
        ["", "#"].map((end) => `${scheme}://json-schema.org/${draft}/schema${end}`),
      ),
    ),
  )("takes %s only when the answer check can read it", ($schema) => {
    const named = { ...schema, $schema };
    const checked = checkAnswerText({ schema: named, text: '{"ok":true}' });
    const isReadable = checked.outcome === "valid";
    expect(fitOfFixture({ schema: named }).outcome).toBe(isReadable ? "fits" : "refused");
  });
});

describe("a verdict an LLM gave", () => {
  const scored = CORPUS.filter(
    (fixture) => fixture.expected.outcome === "fits" && fixture.expected.scoreField,
  );

  /** @scenario "A verdict an LLM gave is never written as a probability" */
  it.each(scored.map((fixture) => [fixture.id, fixture] as const))("%s", (_id, fixture) => {
    const result = fitOfFixture(fixture);
    if (result.outcome !== "fits") throw new Error(result.reason);
    const verdict = { questionId: QUESTION_ID, probability: 1 };
    expect(result.fill({ verdict, answeredBy: "llm" })).toEqual({
      outcome: "not_filled",
      reason: "score_not_a_probability",
    });
  });
});

/** What the rule says about a fixture, with what it writes for each hand-written decision. */
function observe(fixture: SchemaFixture): unknown {
  const result = fitOfFixture(fixture);
  if (result.outcome === "refused") return result;
  const written = fixture.examples.map((example) => {
    if (!example.decision) return "no decision";
    const filling = result.fill({
      verdict: { questionId: QUESTION_ID, ...example.decision },
      answeredBy: "decision",
    });
    return filling.outcome === "filled" ? (JSON.parse(filling.content) as unknown) : filling;
  });
  return {
    outcome: "fits",
    verdictField: result.verdictField,
    scoreField: result.scoreField,
    coverage: coverageOf(fixture),
    written,
  };
}

/** What the fixture says: the outcome and, written by hand, the answers. */
function wanted(fixture: SchemaFixture): unknown {
  const { expected } = fixture;
  if (expected.outcome === "refused") return expected;
  const result = fitOfFixture(fixture);
  return {
    ...expected,
    coverage: result.outcome === "fits" ? expectedCoverageOf(result.question) : [],
    written: fixture.examples.map((example) => example.json),
  };
}

/** The answers a fitting fixture's examples cover: both sides, or every option. */
function coverageOf(fixture: SchemaFixture): string[] {
  const answers = fixture.examples.flatMap(({ decision }) =>
    decision ? [String(expectedVerdictOf({ decision }))] : [],
  );
  return [...new Set(answers)].toSorted();
}

/** Every option, or for a long list of options the first and the last. */
function expectedCoverageOf(question: InstantEvalQuestion): string[] {
  if (question.kind !== "category") return ["false", "true"];
  const names = question.options.map((option) => option.name);
  const [first] = names;
  const last = names.at(-1);
  const covered =
    names.length > 10 && first !== undefined && last !== undefined ? [first, last] : names;
  return covered.toSorted();
}
