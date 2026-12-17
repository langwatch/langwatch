/**
 * Every fixture on every backend kind through the real channels with fake upstreams. This proves
 * our mapping and our checking; it does not show that a real model obeys a schema. Streaming is
 * not covered: no judge backend streams.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import {
  isInstantEvalJudgeLlmKind,
  type InstantEvalJudgeBackendKind,
} from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { instantEvalGeminiSchemaOf } from "../../rules/instant-eval-gemini-wire.rules.ts";
import { askLlmDirectly } from "./ask-llm-directly.ts";
import { CORPUS } from "./corpus.ts";
import { FAKE_UPSTREAMS } from "./fake-upstreams.ts";
import { fitOfFixture } from "./fixture-fit.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import { verdictOfJson } from "./json-verdict.ts";
import { runDecisionKind } from "./run-decision-kind.ts";
import { runLlmKind } from "./run-llm-kind.ts";
import { isSameVerdict } from "./same-verdict.ts";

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

const fits = CORPUS.filter((fixture) => fixture.expected.outcome === "fits");

/** What the caller sent: the schema, and the instructions when the fixture has its own. */
const callerOf = ({ schema, instructions }: SchemaFixture) => ({
  schema,
  ...(instructions === undefined ? {} : { instructions }),
});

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
            ...callerOf(fixture),
            reply: example.decision,
          });
          expect(run.outcome, `${fixture.id} on ${kind}`).toEqual({
            outcome: "valid",
            json: example.json,
          });
          expect(run.log?.bodies).toHaveLength(1);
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
      const result = fitOfFixture(fixture);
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
      ...callerOf(fixture),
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
