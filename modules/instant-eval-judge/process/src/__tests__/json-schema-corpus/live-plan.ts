/**
 * Every call of a whole live run with its expected and worst cost, known before the first send.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
  isInstantEvalJudgeLlmKind,
  toClassifierQuestions,
} from "@langwatch/instant-eval-judge-contract";

import { decisionRequestBodyOf } from "../../rules/instant-eval-decision-wire.rules.ts";
import { instantEvalJudgeCallCostOf } from "../../rules/instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalLlmJudgeBodyOf,
  instantEvalLlmJudgePromptOf,
} from "../../rules/instant-eval-llm-judge-wire.rules.ts";
import { instantEvalLlmToolCallBodyOf } from "../../rules/instant-eval-llm-tool-call-wire.rules.ts";
import { fitOfFixture } from "./fixture-fit.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import type { LiveCall } from "./live-call.ts";
import { liveOutputCapOf } from "./live-output-cap.ts";
import { INSTRUCTIONS, LIVE_TEXT, TOOL } from "./run-constants.ts";

/** Sends the classifier channel may make for one call. */
const CLASSIFIER_ATTEMPTS = 5;
const EXPECTED_LLM_OUTPUT_TOKENS = 400;

export function planLiveCalls({
  table,
  pricing,
  corpus,
}: {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  corpus: readonly SchemaFixture[];
}): LiveCall[] {
  const calls: LiveCall[] = [];
  for (const [name, config] of Object.entries(table.backends)) {
    if (!config.enabled) continue;
    const backend: PricedBackend = {
      name,
      kind: config.kind,
      model: config.model,
      outputCap: liveOutputCapOf(config),
    };
    for (const fixture of corpus) {
      const fit = fitOfFixture(fixture);
      const question = fit.outcome === "fits" ? fit.question : undefined;
      const roles = rolesOf({ kind: config.kind, fixture, hasQuestion: question !== undefined });
      for (const role of roles) {
        const bytes = bytesOf(bodyOf({ backend, fixture, role, question }));
        calls.push({
          fixtureId: fixture.id,
          backend: name,
          kind: config.kind,
          role,
          expectedNanoUsd: expectedNanoUsdOf({ bytes, backend, pricing }),
          worstNanoUsd: worstNanoUsdOf({ bytes, backend, pricing }),
        });
      }
    }
  }
  return calls;
}

/** A decision backend is asked only what fits; an LLM takes every sendable schema, fits twice. */
function rolesOf({
  kind,
  fixture,
  hasQuestion,
}: {
  kind: InstantEvalJudgeBackendKind;
  fixture: SchemaFixture;
  hasQuestion: boolean;
}): LiveCall["role"][] {
  if (!isInstantEvalJudgeLlmKind(kind)) return hasQuestion ? ["direct"] : [];
  if (fixture.notSendable) return [];
  return hasQuestion ? ["schema", "direct"] : ["schema"];
}

type PricedBackend = Readonly<{
  name: string;
  kind: InstantEvalJudgeBackendKind;
  model: string | undefined;
  outputCap: number;
}>;

const utf8 = new TextEncoder();

/** A token per byte of the body, the input at the dearer rate, plus the whole output cap. */
function worstNanoUsdOf({
  bytes,
  backend,
  pricing,
}: {
  bytes: number;
  backend: PricedBackend;
  pricing: InstantEvalJudgeRoutePricing;
}): number {
  const price = pricing.backends[backend.name];
  if (!price) return Number.POSITIVE_INFINITY;
  const rates = price.longContext ? [price, price.longContext] : [price];
  const inputRate = Math.max(...rates.map((rate) => rate.usdPerMillionInputTokens));
  const outputRate = Math.max(...rates.map((rate) => rate.usdPerMillionOutputTokens));
  const sends = backend.kind === "jev" ? CLASSIFIER_ATTEMPTS : 1;
  // USD per million tokens is nano-USD per thousand tokens.
  return Math.ceil(sends * (bytes * inputRate + backend.outputCap * outputRate) * 1_000);
}

function expectedNanoUsdOf({
  bytes,
  backend,
  pricing,
}: {
  bytes: number;
  backend: PricedBackend;
  pricing: InstantEvalJudgeRoutePricing;
}): number {
  const cost = instantEvalJudgeCallCostOf({
    backend: backend.name,
    inputTokens: Math.ceil(bytes / 4),
    outputTokens: isInstantEvalJudgeLlmKind(backend.kind) ? EXPECTED_LLM_OUTPUT_TOKENS : 0,
    pricing,
  });
  return cost.outcome === "priced" ? cost.costNanoUsd : Number.POSITIVE_INFINITY;
}

const bytesOf = (body: unknown): number => utf8.encode(JSON.stringify(body)).length;

/** The request body of one call, as its channel builds it. */
function bodyOf({
  backend,
  fixture,
  role,
  question,
}: {
  backend: PricedBackend;
  fixture: SchemaFixture;
  role: LiveCall["role"];
  question: InstantEvalQuestion | undefined;
}): unknown {
  const model = backend.model ?? "model";
  const { kind } = backend;
  if (!isInstantEvalJudgeLlmKind(kind)) {
    const questions = question ? [question] : [];
    return kind === "jev"
      ? { state: LIVE_TEXT, model: "jev-latest", questions: toClassifierQuestions(questions) }
      : decisionRequestBodyOf({
          wire: "openai_decisions",
          providerModel: model,
          text: LIVE_TEXT,
          questions,
        });
  }
  const maxOutputTokens = backend.outputCap;
  if (role === "direct" && question) {
    const prompt = instantEvalLlmJudgePromptOf({ job: "llm_judge", question, text: LIVE_TEXT });
    return instantEvalLlmJudgeBodyOf({ wire: kind, model, prompt, maxOutputTokens });
  }
  const tools = [
    {
      name: TOOL,
      description: "Give the answer.",
      parameters: fixture.schema as Record<string, unknown>,
    },
  ];
  const prompt = {
    system: fixture.instructions ?? INSTRUCTIONS,
    user: LIVE_TEXT,
    tools,
    forcedTool: TOOL,
  };
  return instantEvalLlmToolCallBodyOf({ wire: kind, model, prompt, maxOutputTokens });
}
