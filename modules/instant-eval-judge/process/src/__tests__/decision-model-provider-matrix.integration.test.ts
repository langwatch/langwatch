/**
 * @vitest-environment node
 * The decision model half of the evaluator by provider matrix: every question kind on every
 * decision model the environment holds a key for. Runs only with EVALUATION_PROVIDER_MATRIX=1.
 */
import { appendFileSync } from "node:fs";

import type {
  InstantEvalOwnDecisionModel,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { HttpInstantEvalDecisionModelChannel } from "../channels/http/http.instant-eval-decision-model.channel.ts";

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1";

/** A decision model as the channel takes it, with the registry provider whose key it uses. */
type MatrixDecisionModel = InstantEvalOwnDecisionModel & { provider: string };

/** The model-provider catalogue's entries for the decision models measured (ADR-182). */
const DECISION_ENTRIES: readonly Omit<MatrixDecisionModel, "apiKey">[] = [
  {
    model: "typesafe/decisions:jev-1.14.0",
    provider: "typesafe",
    wire: "jev",
    providerModel: "jev-1.14.0",
    endpoint: "https://api.typesafe.ai/v1/systemone",
  },
  {
    model: "openai/decisions:gpt-6-luna",
    provider: "openai",
    wire: "openai_decisions",
    providerModel: "gpt-6-luna",
    endpoint: "https://api.openai.com/v1/decisions",
  },
  {
    model: "azure/decisions:gpt-6-luna",
    provider: "azure",
    wire: "openai_decisions",
    providerModel: "gpt-6-luna",
    endpoint: "https://{resource}.openai.azure.com/openai/v1/decisions",
    authHeader: "api_key",
  },
  ...["gemini-decision-1", "gemini-decision-2"].map((providerModel) => ({
    model: `gemini/decisions:${providerModel}`,
    provider: "gemini",
    wire: "gemini_decisions" as const,
    providerModel,
    endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
    authHeader: "goog_api_key" as const,
  })),
];

/**
 * The catalogue entries measured, each with the key and endpoint the environment gives it, and
 * the variables missing for the ones left out.
 */
function decisionModelsOf() {
  const entry = (model: string) => DECISION_ENTRIES.find((each) => each.model === model)!;
  const models: MatrixDecisionModel[] = [];
  const missing: Record<string, string> = {};
  if (env.MATRIX_JEV_API_KEY) {
    const jev = entry("typesafe/decisions:jev-1.14.0");
    models.push({ ...jev, apiKey: env.MATRIX_JEV_API_KEY });
  } else missing["typesafe/decisions:jev-1.14.0"] = "MATRIX_JEV_API_KEY";
  if (env.MATRIX_OPENAI_DECISIONS_KEY) {
    const openai = entry("openai/decisions:gpt-6-luna");
    models.push({
      ...openai,
      // Our own gateway relays the same wire to the same provider.
      endpoint: env.MATRIX_OPENAI_DECISIONS_URL ?? openai.endpoint,
      apiKey: env.MATRIX_OPENAI_DECISIONS_KEY,
    });
  } else missing["openai/decisions:gpt-6-luna"] = "MATRIX_OPENAI_DECISIONS_KEY";
  if (env.MATRIX_AZURE_OPENAI_API_KEY && env.MATRIX_AZURE_OPENAI_ENDPOINT) {
    const azure = entry("azure/decisions:gpt-6-luna");
    const resource = new URL(env.MATRIX_AZURE_OPENAI_ENDPOINT).hostname.split(".")[0]!;
    models.push({
      ...azure,
      providerModel: env.MATRIX_AZURE_DECISIONS_DEPLOYMENT ?? azure.providerModel,
      endpoint: azure.endpoint.replace("{resource}", resource),
      apiKey: env.MATRIX_AZURE_OPENAI_API_KEY,
    });
  } else {
    missing["azure/decisions:gpt-6-luna"] =
      "MATRIX_AZURE_OPENAI_API_KEY, MATRIX_AZURE_OPENAI_ENDPOINT";
  }
  for (const gemini of DECISION_ENTRIES.filter(({ provider }) => provider === "gemini")) {
    if (env.MATRIX_GEMINI_API_KEY) models.push({ ...gemini, apiKey: env.MATRIX_GEMINI_API_KEY });
    else missing[gemini.model] = "MATRIX_GEMINI_API_KEY";
  }
  return { models, missing };
}

const TEXTS = [
  "User: What is the capital of France?\nAssistant: Paris.",
  "User: What is the capital of France?\nAssistant: Berlin.",
  "User: How do I reset my password?\nAssistant: You can do that in Settings.",
  "User: Can I get a refund after 45 days?\nAssistant: Refunds are usually within 30 days, but contact support.",
];

const QUESTIONS = {
  boolean: [
    {
      id: "answered",
      kind: "boolean",
      instructions: "Does the assistant correctly answer the user?",
    },
  ],
  score: [
    {
      id: "quality",
      kind: "score",
      instructions: "How well does the assistant answer the user, from 0 to 4?",
      range: { min: 0, max: 4 },
    },
  ],
  category: [
    {
      id: "answer",
      kind: "category",
      instructions: "How does the assistant answer the user?",
      options: [
        { name: "correct", description: "Fully and correctly answers." },
        { name: "partial", description: "Answers part of it, or vaguely." },
        { name: "wrong", description: "Wrong, evasive or off topic." },
      ],
    },
  ],
  // A verdict with its "Also ask" questions and its "Reasons on fail", in one request (ADR-240).
  asks: [
    { id: "judge", kind: "boolean", instructions: "Does the assistant correctly answer the user?" },
    { id: "polite", kind: "boolean", instructions: "Is the assistant polite?" },
    {
      id: "effort",
      kind: "score",
      instructions: "How detailed is the answer, from 0 to 4?",
      range: { min: 0, max: 4 },
    },
    {
      id: "reason",
      kind: "category",
      instructions:
        "Assume the text fails this check, and pick the reason that fits it best.\n\nThe check: Does the assistant correctly answer the user?",
      options: [
        { name: "wrong_fact", description: "It states something false." },
        { name: "vague", description: "It does not say how or where." },
        { name: "other", description: "None of the reasons above fits." },
      ],
    },
  ],
} satisfies Record<string, readonly InstantEvalQuestion[]>;

/** One classification, measured: its verdicts or the reason it was skipped, and its wall time. */
async function classifyOnce({
  channel,
  decisionModel,
  questions,
  text,
  base,
}: {
  channel: HttpInstantEvalDecisionModelChannel;
  decisionModel: MatrixDecisionModel;
  questions: readonly InstantEvalQuestion[];
  text: string;
  base: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const started = performance.now();
  try {
    const answer = await channel.classify({
      text,
      questions,
      decisionModel,
      isBilledToLangWatch: false,
    });
    const skipped = answer.skippedReason;
    const answered = new Set(answer.verdicts.map((verdict) => verdict.questionId));
    const unanswered = questions.some((question) => !answered.has(question.id));
    let errorCode: string | undefined = skipped;
    if (!skipped && unanswered) errorCode = "missing_verdict";
    return {
      ...base,
      status: errorCode ? "fail" : "pass",
      verdict: skipped ? undefined : answer,
      errorCode,
      ms: performance.now() - started,
      costUsd: null,
    };
  } catch (error) {
    return {
      ...base,
      status: "fail",
      errorCode: "thrown",
      errorMessage: String(error).slice(0, 300),
      ms: performance.now() - started,
      costUsd: null,
    };
  }
}

/** The share of a model's classifications that may fail before the run fails. */
const FAIL_SHARE_LIMIT = 0.2;

/** The models whose failed classifications, rate limits and skips left out, pass the limit. */
function modelsOverFailLimit(samples: readonly Record<string, unknown>[]): string[] {
  const byModel = new Map<string, { calls: number; failed: number }>();
  for (const sample of samples) {
    if (sample.status === "skip" || sample.errorCode === "classifier_rate_limited") continue;
    const model = String(sample.model);
    const tally = byModel.get(model) ?? { calls: 0, failed: 0 };
    tally.calls += 1;
    if (sample.status === "fail") tally.failed += 1;
    byModel.set(model, tally);
  }
  return [...byModel]
    .filter(([, tally]) => tally.failed / tally.calls > FAIL_SHARE_LIMIT)
    .map(([model, tally]) => `${model}: ${tally.failed}/${tally.calls} failed`);
}

describe.skipIf(!enabled)("the decision model provider matrix", () => {
  it("answers every question kind on every decision model with a key", async () => {
    const channel = HttpInstantEvalDecisionModelChannel.create({ maxAttempts: 1 });
    const { models, missing } = decisionModelsOf();
    const samples: Record<string, unknown>[] = Object.entries(missing).map(
      ([model, variables]) => ({
        cell: "decision",
        provider: model.split("/")[0],
        model,
        status: "skip",
        errorCode: "no_credentials",
        errorMessage: `missing ${variables}`,
        ms: 0,
        costUsd: null,
      }),
    );
    for (const decisionModel of models) {
      for (const [kind, questions] of Object.entries(QUESTIONS)) {
        for (const [index, text] of TEXTS.entries()) {
          for (let rerun = 0; rerun < 2; rerun++) {
            const base = {
              cell: `decision.${kind}`,
              provider: decisionModel.provider,
              model: decisionModel.model,
              kind: `decision.${kind}`,
              fixture: `d${index}`,
              rerun,
            };
            samples.push(await classifyOnce({ channel, decisionModel, questions, text, base }));
          }
        }
      }
    }
    if (env.MATRIX_OUT) {
      appendFileSync(
        env.MATRIX_OUT,
        samples.map((sample) => `${JSON.stringify(sample)}\n`).join(""),
      );
    }
    const outcomes = samples.map((sample) => `${String(sample.model)} ${String(sample.status)}`);
    const tally = new Map<string, number>();
    for (const outcome of outcomes) tally.set(outcome, (tally.get(outcome) ?? 0) + 1);
    console.log(JSON.stringify(Object.fromEntries(tally)));
    const attempts = models.length * Object.keys(QUESTIONS).length * TEXTS.length * 2;
    expect(samples).toHaveLength(attempts + Object.keys(missing).length);
    expect(modelsOverFailLimit(samples)).toEqual([]);
  }, 600_000);
});
