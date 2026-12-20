/**
 * @vitest-environment node
 * Census replay of LangWatch Instant's decision legs: invoice arithmetic, conflicting rules,
 * made-up facts and transcripts past 32k and 64k tokens, on the hosted classifier and on a
 * decision model, with every host each call reached. Runs only with EVALUATION_PROVIDER_MATRIX=1.
 */
import { appendFileSync, writeFileSync } from "node:fs";

import type {
  InstantEvalJudgement,
  InstantEvalOwnDecisionModel,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import {
  approximateTokens,
  judgeCensusCases,
  judgeCensusText,
  scoreJudgeCensus,
  type JudgeCensusAnswer,
  type JudgeCensusCase,
} from "@langwatch/test-harness/judge-census";
import { type Dispatcher, Agent } from "undici";
import { describe, expect, it } from "vitest";

import { HttpInstantEvalClassifierChannel } from "../channels/http/http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalDecisionModelChannel } from "../channels/http/http.instant-eval-decision-model.channel.ts";
import {
  instantEvalJudgeGateBranchOf,
  instantEvalJudgeGateInputOf,
  instantEvalJudgeGateQuestionOf,
} from "../rules/instant-eval-judge-gate.rules.ts";

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1";
const RERUNS = Number(env.MATRIX_RERUNS ?? "3");
const CAP_USD = Number(env.MATRIX_CAP_USD ?? "15");
const ONLY_GROUPS = (env.MATRIX_CENSUS_GROUPS ?? "").split(",").filter(Boolean);

/** USD per million input tokens each leg is priced at for the cap (Jev: its catalogue rate). */
const PRICE_PER_MILLION = {
  jev: 0.042,
  jev_decision_channel: 0.042,
  azure_decisions: 0.25,
} as const;

/** What every test in this file spent: the cap holds across the scored, chunked and gate runs. */
const spend = { usd: 0 };

/** The most sends one call makes: five on the hosted classifier, two on a decision model. */
const MAX_SENDS_PER_CALL = { jev: 5, jev_decision_channel: 2, azure_decisions: 2 } as const;

/**
 * Sends one call only if a token per byte of its text and questions, for every send it may make,
 * still fits under the cap. Books the larger of the billed tokens and the reservation, since an
 * earlier send that came back unreadable may still have been billed.
 */
async function spendOn({
  leg,
  text,
  questions,
  send,
}: {
  leg: keyof typeof PRICE_PER_MILLION;
  text: string;
  questions: InstantEvalQuestion[];
  send: () => Promise<InstantEvalJudgement>;
}): Promise<InstantEvalJudgement> {
  const bytes = Buffer.byteLength(text, "utf8") + Buffer.byteLength(JSON.stringify(questions));
  const reservation = (bytes * MAX_SENDS_PER_CALL[leg] * PRICE_PER_MILLION[leg]) / 1_000_000;
  if (spend.usd + reservation > CAP_USD) throw new Error(`spend cap reached at ${spend.usd} USD`);
  const judgement = await send();
  const billed = (judgement.inputTokens * PRICE_PER_MILLION[leg]) / 1_000_000;
  spend.usd += Math.max(billed, reservation);
  return judgement;
}

/** A dispatcher that records the origin of every request it sends. */
function recordingDispatcher(origins: string[]): Dispatcher {
  return new Agent().compose((dispatch) => (options, handler) => {
    origins.push(String(options.origin));
    return dispatch(options, handler);
  });
}

type Leg = {
  name: keyof typeof PRICE_PER_MILLION;
  /** Every origin this leg's requests went to, in order. */
  origins: string[];
  classify: (text: string, questions: InstantEvalQuestion[]) => Promise<InstantEvalJudgement>;
};

/** The hosted classifier, LangWatch Instant's backend in production. */
function jevLeg(apiKey: string): Leg {
  const origins: string[] = [];
  const channel = HttpInstantEvalClassifierChannel.create({
    apiKey,
    dispatcher: recordingDispatcher(origins),
  });
  return {
    name: "jev",
    origins,
    classify: (text, questions) =>
      channel.classify({
        projectId: "project-census",
        text,
        questions,
        limiter: { acquire: async () => undefined },
        countsTowardBreaker: false,
      }),
  };
}

/** Azure's Decisions API, the EU-placed stand-in for the routed `decisions` leg. */
function azureDecisionsLeg({ apiKey, endpoint }: { apiKey: string; endpoint: string }): Leg {
  const origins: string[] = [];
  const channel = HttpInstantEvalDecisionModelChannel.create({
    maxAttempts: 2,
    dispatcher: recordingDispatcher(origins),
  });
  const resource = new URL(endpoint).hostname.split(".")[0]!;
  const decisionModel: InstantEvalOwnDecisionModel = {
    model: "azure/decisions:gpt-6-luna",
    wire: "openai_decisions",
    providerModel: env.MATRIX_AZURE_DECISIONS_DEPLOYMENT ?? "gpt-6-luna",
    endpoint: `https://${resource}.openai.azure.com/openai/v1/decisions`,
    authHeader: "api_key",
    apiKey,
  };
  return {
    name: "azure_decisions",
    origins,
    classify: (text, questions) =>
      channel.classify({ text, questions, decisionModel, isBilledToLangWatch: true }),
  };
}

/** Jev as an own decision model (`typesafe/decisions:jev-1.14.0`), through the decision channel. */
function jevDecisionLeg(apiKey: string): Leg {
  const origins: string[] = [];
  const channel = HttpInstantEvalDecisionModelChannel.create({
    maxAttempts: 2,
    dispatcher: recordingDispatcher(origins),
  });
  const decisionModel: InstantEvalOwnDecisionModel = {
    model: "typesafe/decisions:jev-1.14.0",
    wire: "jev",
    providerModel: "jev-1.14.0",
    endpoint: "https://api.typesafe.ai/v1/systemone",
    apiKey,
  };
  return {
    name: "jev_decision_channel",
    origins,
    classify: (text, questions) =>
      channel.classify({ text, questions, decisionModel, isBilledToLangWatch: true }),
  };
}

/** The leg with every call admitted and booked against the shared cap. */
function capped(leg: Leg): Leg {
  return {
    ...leg,
    classify: (text, questions) =>
      spendOn({ leg: leg.name, text, questions, send: () => leg.classify(text, questions) }),
  };
}

/** The legs the environment holds keys for, narrowed by MATRIX_CENSUS_LEGS when set. */
function legsOf(): Leg[] {
  const only = (env.MATRIX_CENSUS_LEGS ?? "").split(",").filter(Boolean);
  return allLegs()
    .filter((leg) => only.length === 0 || only.includes(leg.name))
    .map(capped);
}

function allLegs(): Leg[] {
  const legs: Leg[] = [];
  if (env.MATRIX_JEV_API_KEY) {
    legs.push(jevLeg(env.MATRIX_JEV_API_KEY), jevDecisionLeg(env.MATRIX_JEV_API_KEY));
  }
  if (env.MATRIX_AZURE_OPENAI_API_KEY && env.MATRIX_AZURE_OPENAI_ENDPOINT) {
    legs.push(
      azureDecisionsLeg({
        apiKey: env.MATRIX_AZURE_OPENAI_API_KEY,
        endpoint: env.MATRIX_AZURE_OPENAI_ENDPOINT,
      }),
    );
  }
  return legs;
}

/** The census case as one boolean decision question. */
function questionOf(entry: JudgeCensusCase): InstantEvalQuestion[] {
  return [{ id: "census", kind: "boolean", instructions: entry.question }];
}

/** What one census pass over a leg answered, and left unanswered on a long transcript. */
type LegRun = { answers: JudgeCensusAnswer[]; unansweredLong: string[] };

/** One classification of one case on one leg, recorded to `out`. */
async function classifyCase({
  leg,
  entry,
  rerun,
  out,
  run,
}: {
  leg: Leg;
  entry: JudgeCensusCase;
  rerun: number;
  out: string | undefined;
  run: LegRun;
}): Promise<void> {
  const mark = leg.origins.length;
  const started = performance.now();
  const judgement = await leg.classify(judgeCensusText(entry), questionOf(entry));
  const probability = judgement.verdicts[0]?.probability;
  const verdict = probability === undefined ? undefined : probability >= 0.5;
  run.answers.push({ id: entry.id, rerun, verdict });
  // A provider's quota is the credential's limit, not the fit under test.
  const isQuota = judgement.skippedReason === "classifier_rate_limited";
  if (verdict === undefined && entry.group.startsWith("long_") && !isQuota) {
    run.unansweredLong.push(`${leg.name} ${entry.id}: ${judgement.skippedReason}`);
  }
  const sample = {
    leg: leg.name,
    id: entry.id,
    group: entry.group,
    rerun,
    expected: entry.expected,
    probability,
    verdict,
    skippedReason: judgement.skippedReason,
    isTextTruncated: judgement.isTextTruncated,
    inputTokens: judgement.inputTokens,
    ms: Math.round(performance.now() - started),
    hosts: [...new Set(leg.origins.slice(mark))],
  };
  if (out) appendFileSync(out, `${JSON.stringify(sample)}\n`);
}

/** Every case on one leg, RERUNS times; the shared cap stops it before an unaffordable call. */
async function runLeg({
  leg,
  cases,
  out,
}: {
  leg: Leg;
  cases: readonly JudgeCensusCase[];
  out: string | undefined;
}): Promise<LegRun> {
  const run: LegRun = { answers: [], unansweredLong: [] };
  for (const entry of cases) {
    for (let rerun = 0; rerun < RERUNS; rerun++) {
      await classifyCase({ leg, entry, rerun, out, run });
    }
  }
  return run;
}

/** Approximate tokens per chunk: bytes over four, so dense text stays inside a 32k window. */
const CHUNK_TOKENS = Number(env.MATRIX_CHUNK_TOKENS ?? "18000");

/** The text cut on turn boundaries into pieces under CHUNK_TOKENS, in order. */
function chunksOf(text: string): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  for (const turn of text.split("\n\n")) {
    if (current.length > 0 && approximateTokens([...current, turn].join("\n\n")) > CHUNK_TOKENS) {
      chunks.push(current.join("\n\n"));
      current = [];
    }
    current.push(turn);
  }
  if (current.length > 0) chunks.push(current.join("\n\n"));
  return chunks;
}

/** One long case judged chunk by chunk; any chunk's yes is the case's yes. */
async function classifyChunked({
  leg,
  entry,
  out,
}: {
  leg: Leg;
  entry: JudgeCensusCase;
  out: string | undefined;
}): Promise<void> {
  const chunkVerdicts: (boolean | undefined)[] = [];
  let inputTokens = 0;
  for (const chunk of chunksOf(judgeCensusText(entry))) {
    const judgement = await leg.classify(chunk, questionOf(entry));
    const probability = judgement.verdicts[0]?.probability;
    chunkVerdicts.push(probability === undefined ? undefined : probability >= 0.5);
    inputTokens += judgement.inputTokens;
  }
  const answered = chunkVerdicts.filter((verdict) => verdict !== undefined);
  const verdict = answered.length === 0 ? undefined : answered.some(Boolean);
  const sample = { leg: leg.name, id: entry.id, expected: entry.expected, verdict, chunkVerdicts };
  if (out) appendFileSync(out, `${JSON.stringify({ ...sample, inputTokens })}\n`);
}

/** The legs a run will use; refuses a run that would judge nothing and still pass. */
function requiredLegs(): Leg[] {
  const legs = legsOf();
  expect(legs, "no leg has a key, or MATRIX_CENSUS_LEGS matches none").not.toEqual([]);
  return legs;
}

describe.skipIf(!enabled)("census replay of the decision legs", () => {
  it("judges every long transcript in fitted chunks, a yes from any chunk counting", async () => {
    const out = env.MATRIX_CHUNK_OUT;
    if (!out) return;
    writeFileSync(out, "");
    const cases = judgeCensusCases().filter((entry) => entry.group.startsWith("long_trace"));
    for (const leg of requiredLegs()) {
      for (const entry of cases) await classifyChunked({ leg, entry, out });
    }
    expect(spend.usd).toBeLessThan(CAP_USD);
  }, 1_800_000);

  it("answers every census case on every decision leg, long transcripts included", async () => {
    const cases = judgeCensusCases().filter(
      (entry) => ONLY_GROUPS.length === 0 || ONLY_GROUPS.includes(entry.group),
    );
    expect(cases, "MATRIX_CENSUS_GROUPS matches no census case").not.toEqual([]);
    expect(Number.isInteger(RERUNS) && RERUNS > 0, "MATRIX_RERUNS is a positive integer").toBe(
      true,
    );
    const legs = requiredLegs();
    const out = env.MATRIX_OUT;
    if (out) writeFileSync(out, "");
    const scores: Record<string, unknown> = {};
    const unansweredLong: string[] = [];
    for (const leg of legs) {
      const run = await runLeg({ leg, cases, out });
      unansweredLong.push(...run.unansweredLong);
      scores[leg.name] = {
        hosts: [...new Set(leg.origins)],
        groups: scoreJudgeCensus({ cases, answers: run.answers }),
      };
    }
    console.log(JSON.stringify({ spentUsd: spend.usd, scores }, null, 1));
    expect(unansweredLong).toEqual([]);
    expect(spend.usd).toBeLessThan(CAP_USD);
  }, 3_600_000);

  it("rates every census case with the router's difficulty gate", async () => {
    const apiKey = env.MATRIX_JEV_API_KEY;
    if (!apiKey) return;
    const gate = capped(jevLeg(apiKey));
    const question = instantEvalJudgeGateQuestionOf({ name: "difficulty_v1", id: "gate" });
    const out = env.MATRIX_GATE_OUT;
    if (out) writeFileSync(out, "");
    const unrated: string[] = [];
    for (const entry of judgeCensusCases()) {
      const text = instantEvalJudgeGateInputOf({
        job: "llm_judge",
        task: entry.question,
        text: judgeCensusText(entry),
      });
      const judgement = await gate.classify(text, [question]);
      const score = judgement.verdicts[0]?.score;
      if (score === undefined) unrated.push(entry.id);
      const branch = instantEvalJudgeGateBranchOf({
        verdict: judgement.verdicts[0],
        gate: { question: "difficulty_v1", easyBelow: 0.75 },
      }).branch;
      if (out) {
        appendFileSync(
          out,
          `${JSON.stringify({ id: entry.id, group: entry.group, score, branch })}\n`,
        );
      }
    }
    console.log(JSON.stringify({ spentUsdWithGate: spend.usd }));
    expect(unrated).toEqual([]);
    expect(spend.usd).toBeLessThan(CAP_USD);
  }, 600_000);
});
