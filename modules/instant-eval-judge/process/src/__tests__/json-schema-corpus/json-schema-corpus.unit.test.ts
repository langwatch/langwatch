/**
 * The corpus read by the rule, then run on every backend kind through the real channels with
 * fake upstreams. This proves our mapping and our checking; it does not show that a real model
 * obeys a schema. Streaming is not covered: no judge backend streams.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import {
  fitInstantEvalJsonSchema,
  INSTANT_EVAL_JSON_SCHEMA_REFUSALS,
  isInstantEvalJudgeLlmKind,
  type InstantEvalJudgeBackendKind,
  type InstantEvalQuestion,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { instantEvalGeminiSchemaOf } from "../../rules/instant-eval-gemini-wire.rules.ts";
import { isValidAgainst } from "./answer-check.ts";
import { CORPUS, HAND_MADE_FIXTURES, REAL_FIXTURES } from "./corpus.ts";
import { FAKE_UPSTREAMS } from "./fake-upstreams.ts";
import type { FixtureDecision, SchemaFixture } from "./fixture-types.ts";
import { INSTRUCTIONS, QUESTION_ID } from "./run-constants.ts";
import {
  askLlmDirectly,
  expectedVerdictOf,
  isSameVerdict,
  runDecisionKind,
  runLlmKind,
  verdictOfJson,
} from "./run-fixture.ts";

const KINDS = Object.keys(FAKE_UPSTREAMS) as InstantEvalJudgeBackendKind[];
const DECISION_KINDS = KINDS.filter((kind) => !isInstantEvalJudgeLlmKind(kind));
const LLM_KINDS = KINDS.filter(isInstantEvalJudgeLlmKind);

let agent: MockAgent;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  await agent.close();
});

/** A fresh stand-in socket for one run, so earlier replies never answer a later one. */
async function fresh(): Promise<MockAgent> {
  await agent.close();
  agent = new MockAgent();
  agent.disableNetConnect();
  return agent;
}

const verdictOf = (decision: FixtureDecision): InstantEvalVerdict => ({
  questionId: QUESTION_ID,
  ...decision,
});

const fits = CORPUS.filter((fixture) => fixture.expected.outcome === "fits");
const refused = CORPUS.filter((fixture) => fixture.expected.outcome === "refused");

function fitOf(fixture: SchemaFixture) {
  return fitInstantEvalJsonSchema({
    schema: fixture.schema,
    questionId: QUESTION_ID,
    instructions: INSTRUCTIONS,
  });
}

describe("the corpus itself", () => {
  it("has unique ids and a pinned size and shape", () => {
    const ids = CORPUS.map((fixture) => fixture.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(HAND_MADE_FIXTURES.length).toBe(65);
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

  it("says how many real schemas fit: few, because most ask for reasoning text", () => {
    const fitting = REAL_FIXTURES.filter((fixture) => fixture.expected.outcome === "fits");
    expect(fitting.map((fixture) => fixture.id)).toEqual([
      "deepeval/benchmarks-multiple-choice",
      "deepeval/tree-jailbreaking-on-topic",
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

/** What the rule says about a fixture, with what it writes for each hand-written decision. */
function observe(fixture: SchemaFixture): unknown {
  const result = fitOf(fixture);
  if (result.outcome === "refused") return result;
  const written = fixture.examples.map((example) => {
    if (!example.decision) return "no decision";
    const filling = result.fill(verdictOf(example.decision));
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
  const result = fitOf(fixture);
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

/** A fit as plain data, with what its fill writes for a few verdicts, so two can be compared. */
function describeFit(fixture: SchemaFixture): unknown {
  const result = fitOf(fixture);
  if (result.outcome === "refused") return result;
  const { fill, ...rest } = result;
  const verdicts = [{ probability: 0.9 }, { probability: 0.1 }, { label: "x" }];
  return {
    ...rest,
    filled: verdicts.map((verdict) => fill({ questionId: QUESTION_ID, ...verdict })),
  };
}

const PROBABILITIES = [0, 0.06, 0.4999, 0.5, 0.94, 1];

describe("every backend kind", () => {
  /** @scenario "Every backend kind's answer is valid JSON in the caller's schema with the same verdict" */
  it.each(fits.map((fixture) => [fixture.id, fixture] as const))(
    "answers %s on the decision kinds with the verdict it gave",
    async (_id, fixture) => {
      if (fixture.expected.outcome !== "fits") return;
      const { verdictField, scoreField } = fixture.expected;
      for (const kind of DECISION_KINDS) {
        for (const example of fixture.examples) {
          if (!example.decision) throw new Error("fits need a decision");
          const run = await runDecisionKind({
            kind,
            agent: await fresh(),
            schema: fixture.schema,
            reply: example.decision,
          });
          expect(run.outcome, `${fixture.id} on ${kind}`).toEqual({
            outcome: "valid",
            json: example.json,
          });
          expect(run.log.bodies).toHaveLength(1);
          const { outcome } = run;
          const json = outcome.outcome === "valid" ? outcome.json : undefined;
          expect(isSameVerdict({ json, verdictField, decision: example.decision })).toBe(true);
          expect(run.direct).toMatchObject(example.decision);
        }
        if (
          fixture.examples.every((example) => example.decision && "probability" in example.decision)
        ) {
          await checkProbabilities({ kind, fixture, verdictField, scoreField });
        }
      }
    },
  );

  it.each(CORPUS.filter((fixture) => !fixture.notSendable).map((f) => [f.id, f] as const))(
    "sends %s to every LLM kind as the one forced tool and reads it back",
    async (_id, fixture) => {
      for (const kind of LLM_KINDS) {
        for (const example of fixture.examples) {
          const run = await runLlmKind({
            kind,
            agent: await fresh(),
            schema: fixture.schema,
            reply: { input: example.json },
          });
          expect(run.outcome, `${fixture.id} on ${kind}`).toEqual({
            outcome: "valid",
            json: example.json,
          });
          const sent =
            kind === "gemini_generate_content"
              ? instantEvalGeminiSchemaOf(fixture.schema)
              : fixture.schema;
          expect(run.sentParameters).toEqual(sent);
        }
      }
    },
  );

  it.each(fits.map((fixture) => [fixture.id, fixture] as const))(
    "asks %s of the LLM kinds directly and gets the same verdict",
    async (_id, fixture) => {
      const result = fitOf(fixture);
      if (result.outcome !== "fits" || fixture.expected.outcome !== "fits") return;
      for (const kind of LLM_KINDS) {
        for (const example of fixture.examples) {
          if (!example.decision) throw new Error("fits need a decision");
          const direct = await askLlmDirectly({
            kind,
            agent: await fresh(),
            decision: example.decision,
            question: result.question,
          });
          const written = verdictOfJson({
            json: example.json,
            verdictField: fixture.expected.verdictField,
          });
          expect(direct, `${fixture.id} on ${kind}`).toBe(written);
        }
      }
    },
  );
});

async function checkProbabilities({
  kind,
  fixture,
  verdictField,
  scoreField,
}: {
  kind: InstantEvalJudgeBackendKind;
  fixture: SchemaFixture;
  verdictField: string;
  scoreField: string | undefined;
}): Promise<void> {
  for (const probability of PROBABILITIES) {
    const run = await runDecisionKind({
      kind,
      agent: await fresh(),
      schema: fixture.schema,
      reply: { probability },
    });
    const side = fixture.examples.find(
      (example) =>
        example.decision &&
        "probability" in example.decision &&
        example.decision.probability >= 0.5 === probability >= 0.5,
    );
    const expected = {
      ...(side?.json as object),
      ...(scoreField ? { [scoreField]: probability } : {}),
    };
    expect(run.outcome, `${fixture.id} on ${kind} at ${probability}`).toEqual({
      outcome: "valid",
      json: expected,
    });
    expect(verdictOfJson({ json: expected, verdictField })).toBe(probability >= 0.5);
  }
}

describe("a refused schema", () => {
  /** @scenario "A refused schema never reaches a decision backend" */
  it.each(refused.map((fixture) => [fixture.id, fixture] as const))(
    "%s sends no request to any decision backend",
    async (_id, fixture) => {
      for (const kind of DECISION_KINDS) {
        const run = await runDecisionKind({
          kind,
          agent: await fresh(),
          schema: fixture.schema,
          reply: { probability: 0.9 },
        });
        expect(run.outcome).toEqual({ outcome: "refused", requests: 0 });
        expect(run.log.bodies).toEqual([]);
      }
    },
  );
});

describe("strict mode", () => {
  /** @scenario "Strict mode changes no decision" */
  it("is no input to the rule or to either path, so flipping it changes nothing", async () => {
    for (const fixture of CORPUS) {
      const twin: SchemaFixture = { ...fixture, strict: !fixture.strict };
      expect(describeFit(twin)).toEqual(describeFit(fixture));
      const [example] = fixture.examples;
      if (!example?.decision || fixture.notSendable) continue;
      for (const kind of KINDS) {
        const answers = await Promise.all(
          [fixture, twin].map(async (one) =>
            isInstantEvalJudgeLlmKind(kind)
              ? runLlmKind({
                  kind,
                  agent: await fresh(),
                  schema: one.schema,
                  reply: { input: example.json },
                })
              : runDecisionKind({
                  kind,
                  agent: await fresh(),
                  schema: one.schema,
                  reply: example.decision as FixtureDecision,
                }),
          ),
        );
        expect(answers[0]?.outcome).toEqual(answers[1]?.outcome);
        expect(answers[0]?.outcome.outcome).toBe("valid");
      }
    }
  });
});
