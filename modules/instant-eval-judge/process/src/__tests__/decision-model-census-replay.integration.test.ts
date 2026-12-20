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

/** The legs the environment holds keys for, narrowed by MATRIX_CENSUS_LEGS when set. */
function legsOf(): Leg[] {
  const only = (env.MATRIX_CENSUS_LEGS ?? "").split(",").filter(Boolean);
  return allLegs().filter((leg) => only.length === 0 || only.includes(leg.name));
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

/** What one census pass over a leg spent, answered, and left unanswered on a long transcript. */
type LegRun = { spentUsd: number; answers: JudgeCensusAnswer[]; unansweredLong: string[] };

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
  run.spentUsd += (judgement.inputTokens * PRICE_PER_MILLION[leg.name]) / 1_000_000;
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

/** Every case on one leg, RERUNS times, stopping at the cap with what came before. */
async function runLeg({
  leg,
  cases,
  out,
  spentBeforeUsd,
}: {
  leg: Leg;
  cases: readonly JudgeCensusCase[];
  out: string | undefined;
  spentBeforeUsd: number;
}): Promise<LegRun> {
  const run: LegRun = { spentUsd: 0, answers: [], unansweredLong: [] };
  for (const entry of cases) {
    for (let rerun = 0; rerun < RERUNS; rerun++) {
      const spent = spentBeforeUsd + run.spentUsd;
      if (spent >= CAP_USD) throw new Error(`spend cap reached at ${spent} USD`);
      await classifyCase({ leg, entry, rerun, out, run });
    }
  }
  return run;
}

describe.skipIf(!enabled)("census replay of the decision legs", () => {
  it("answers every census case on every decision leg, long transcripts included", async () => {
    const cases = judgeCensusCases().filter(
      (entry) => ONLY_GROUPS.length === 0 || ONLY_GROUPS.includes(entry.group),
    );
    const out = env.MATRIX_OUT;
    if (out) writeFileSync(out, "");
    let spentUsd = 0;
    const scores: Record<string, unknown> = {};
    const unansweredLong: string[] = [];
    for (const leg of legsOf()) {
      const run = await runLeg({ leg, cases, out, spentBeforeUsd: spentUsd });
      spentUsd += run.spentUsd;
      unansweredLong.push(...run.unansweredLong);
      scores[leg.name] = {
        hosts: [...new Set(leg.origins)],
        groups: scoreJudgeCensus({ cases, answers: run.answers }),
      };
    }
    console.log(JSON.stringify({ spentUsd, scores }, null, 1));
    expect(unansweredLong).toEqual([]);
    expect(spentUsd).toBeLessThan(CAP_USD);
  }, 3_600_000);

  it("rates every census case with the router's difficulty gate", async () => {
    const apiKey = env.MATRIX_JEV_API_KEY;
    if (!apiKey) return;
    const gate = jevLeg(apiKey);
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
    expect(unrated).toEqual([]);
  }, 600_000);
});
